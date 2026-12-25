// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
(function () {
  'use strict';

  var RANK = { view: 1, live: 2, full: 3 };
  var ACCENTS = ['#f59e0b', '#c2410c', '#22d3ee', '#e879f9', '#a3e635', '#ffffff'];
  var S = {
    tab: 'play', device: null, status: null, banks: [], bank: 0, media: [], modules: [], theme: null,
    themes: [], devices: [], editing: false, sheet: null, msg: '', msgErr: false, token: null, failures: 0,
    sys: null, sysData: {}, sysFresh: false,  // Setup: the page that is open (null: the index), what each row last answered
    sysFrom: null,                            // where a page was opened from, when Back should return there ('room': the Shaders link of the Room; 'index': the Setup index)
    // The Workspace shell (D65, D72). S.tab is which build is on the page: play (Pads, Library and Shaders), shape
    // (Effect, Picture and Sound), room (Scenes, Walls and Guests), each of them ONE build with a column per screen,
    // or system (the Setup index, a page of it, and Shape > Mapping). S.part is the open column of each of the
    // three; S.last is the screen each area was left on.
    part: { now: 'now', play: 'pads', shape: 'effect', room: 'scenes' }, last: {}, menu: ''
  };
  var app = document.getElementById('app');
  var offlineBanner = document.getElementById('offline');

  // ---- helpers --------------------------------------------------------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    var add = function (kid) {
      if (kid === null || kid === undefined || kid === false) return;
      if (Array.isArray(kid)) return kid.forEach(add);
      el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    };
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return el;
  }
  function can(role) { return role === 'op' ? canOp() : !!S.device && RANK[S.device.role] >= RANK[role]; }
  // Who may do what (D80). The box says this device's reach in one word (GET /api/status, "reach": owner, operator,
  // presenter, guest or watch); before the first status it is taken from the role. can('op') is what an Operator
  // gained with D80; a "presenter" (a support session below full) keeps what a presenter had; a phone that was
  // paired as a presenter from a controller's code before D80 is a Guest, and the box says so in its role. The box decides all of it again (mctl/policy.py): this only leaves out what it refuses.
  function reach() {
    if (S.status && S.status.reach) return S.status.reach;
    var d = S.device;
    if (!d) return 'watch';
    if (d.role === 'full') return 'owner';
    if (d.role === 'live') return d.remote ? 'presenter' : 'operator';
    return 'watch';
  }
  function canOp() { var r = reach(); return r === 'owner' || r === 'operator'; }
  function canGuest() { return reach() === 'guest'; }
  function guestsLocked() { return !!(S.status && S.status.guest_controls && S.status.guest_controls.locked); }
  // What room.js, shaders.js and effects.js ask with can('full') is the Operator's since D80 (setting up the room,
  // presets, sets, uploads); what stays the Owner's there (MIDI, DMX, switching a feature) they ask with owner().
  function ctxCan(role) { return role === 'full' ? canOp() : can(role); }
  function base(path) { return (path || '').split('/').pop(); }
  function clock(sec) {
    if (typeof sec !== 'number' || sec < 0) return '--:--';
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function throttle(fn, ms) {
    var last = 0, timer = null, args;
    return function () {
      args = arguments;
      var wait = ms - (Date.now() - last);
      if (wait <= 0) { last = Date.now(); fn.apply(null, args); }
      else if (!timer) timer = setTimeout(function () { timer = null; last = Date.now(); fn.apply(null, args); }, wait);
    };
  }

  // ms, if given: a request the node has not answered in that time is answered as a lost connection (the first status
  // and hello of boot, so the first screen is never blank for good)
  function api(method, path, body, ms) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (method === 'POST') {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-MCTL-Request'] = '1';
      opts.body = JSON.stringify(body || {});
    }
    var asked = fetch(path, opts);
    if (ms) asked = Promise.race([asked, new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('late')); }, ms); })]);
    return asked.then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        S.failures = 0;
        offlineBanner.hidden = true;
        if (r.status === 401 && S.device) { S.device = null; render(); }
        if (r.status === 403 && data && data.https && !S.booting) httpsNotice(data);     // owner access is over https:// now (D79)
        if (method === 'POST' && r.ok) pageStateSoon();   // a System page's state line follows what was just changed
        return { ok: r.ok, status: r.status, data: data };
      });
    }, function () {
      S.failures++;
      if (S.failures >= 2) offlineBanner.hidden = false;
      return { ok: false, status: 0, data: { error: 'no connection to the node' } };
    });
  }
  // An error the node gives is a phrase ("the player is restarting"): where the panel shows one as a line of its
  // own it begins with a capital, as every line of the panel does
  function sentence(t) { t = String(t || ''); return t.charAt(0).toUpperCase() + t.slice(1); }
  function say(text, isErr) { S.msg = isErr ? sentence(text) : (text || ''); S.msgErr = !!isErr; var m = document.getElementById('msg'); if (m) { m.textContent = S.msg; m.className = 'msg' + (isErr ? ' err' : ''); } }
  // A press the node is slow to answer says so after a moment, in place of whatever the line said before; the answer
  // (or its error) then takes the line as usual, and a quiet answer clears the waiting words
  var WAITING = 'Waiting for the node...';
  function act(method, path, body, after) {
    var slow = setTimeout(function () { say(WAITING); }, 1500);
    return api(method, path, body).then(function (r) {
      clearTimeout(slow);
      if (S.msg === WAITING && !S.msgErr) say('');
      if (!r.ok) say(r.data.error || 'Something went wrong', true);
      else if (after) after(r.data);
      return r;
    });
  }

  // ---- data loading ---------------------------------------------------
  function loadAll() {
    return Promise.all([
      api('GET', '/api/status'), api('GET', '/api/pads'), api('GET', '/api/media'),
      api('GET', '/api/modules'), api('GET', '/api/theme'), canOp() ? api('GET', '/api/devices') : null
    ]).then(function (r) {
      if (r[0].ok) { S.status = r[0].data; S.device = r[0].data.device; }
      if (r[1].ok) padsGot(r[1].data);
      if (r[2].ok) { S.media = r[2].data.files; S.mediaInfo = r[2].data; }
      if (r[3].ok) S.modules = r[3].data.modules;
      if (r[4].ok) { S.theme = r[4].data.theme; S.themes = r[4].data.available; S.themeSkipped = r[4].data.skipped || []; S.accentDropped = r[4].data.accent_dropped || ''; markLook(); }
      if (r[5] && r[5].ok) S.devices = r[5].data.devices;
    });
  }
  // A tap is a press and a release on one control. A redraw that comes between the two (a timer's look at the box)
  // puts a new control under the finger, and the tap does nothing: in a show, a button that does not answer. So what
  // a timer would draw waits while a press is down, and comes just after the release (after its click).
  // A press: each pointer that is down with its main button (a touch, a pen, a left click: two fingers are two, and
  // the first one still holds when the second lifts), and Enter or Space held on a control (let go by the same key).
  // Everything lets go when a menu opens (a right click on a Mac sends no pointerup), when the window itself loses
  // the focus (a field losing it to the next does not count) or when the page is hidden.
  var downPointers = {}, downKey = null, afterPress = {};
  function pressing() { return downKey !== null || Object.keys(downPointers).length > 0; }
  function letGo() {
    if (pressing()) return;
    var q = afterPress; afterPress = {};
    setTimeout(function () { Object.keys(q).forEach(function (k) { q[k](); }); }, 0);
  }
  function letGoAll() { downPointers = {}; downKey = null; letGo(); }
  document.addEventListener('pointerdown', function (e) { if (!(e.button > 0)) downPointers[e.pointerId] = true; }, true);
  ['pointerup', 'pointercancel'].forEach(function (t) { document.addEventListener(t, function (e) { delete downPointers[e.pointerId]; letGo(); }, true); });
  document.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) downKey = e.key; }, true);
  document.addEventListener('keyup', function (e) { if (e.key === downKey) { downKey = null; letGo(); } }, true);
  document.addEventListener('contextmenu', letGoAll, true);
  window.addEventListener('blur', function (e) { if (e.target === window) letGoAll(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') letGoAll(); });
  // whenFree(key, fn): fn now, or once just after the release (a later fn of the same key replaces an earlier one).
  // held(key, again): for a timed look, just before it draws: false when nothing is pressed (draw now); true when a
  // press is down, and then `again` (the look itself, so the drawing is of fresh data) runs just after the release.
  function whenFree(key, fn) { if (pressing()) afterPress[key] = fn; else fn(); }
  function held(key, again) { if (!pressing()) return false; afterPress[key] = again; return true; }
  // Gives back the promise of the answer, so a card that draws itself from S.status can wait for it
  function poll() {
    if (!S.device || document.visibilityState === 'hidden') return Promise.resolve();
    return api('GET', '/api/status').then(function (r) {
      if (r.ok) {
        var was = !!(S.status && S.status.support && S.status.support.active), reached = reach();
        S.status = r.data;
        var now = !!(r.data.support && r.data.support.active);
        if (was !== now) return whenFree('render', render);          // a session started or ended: show or hide the banner
        if (reached !== reach() && S.device && S.device.role === 'view') return whenFree('render', render);      // guest controls were locked or opened
        var left = document.getElementById('supportleft');
        if (left && now) left.textContent = (S.device && S.device.remote ? 'You are connected as remote support' : 'Remote support session is open') + ' · ' + mins(r.data.support.seconds_left) + ' left';
        patchLive();
        if (window.mctlEffects) window.mctlEffects.patch(shaderCtx());       // the Effects card
        if (window.mctlRoom && window.mctlRoom.patch) window.mctlRoom.patch();
      }
    });
  }

  // ---- connect --------------------------------------------------------
  // Every path to the pairing screen (boot, a 401, Log out, a factory reset) comes through render() and here: the
  // screen asks the box afresh each time it is drawn whether owner codes are https-only, and "I have a recovery
  // code" withholds its field until the answer is in (review of #122, M2).
  // owner codes over https:// only, and this page on http:// (D79); the address the node gave, if it is an https:// one
  function ownerHttpsOnly(hello) { return !!(hello && hello.owner_https_only && location.protocol === 'http:'); }
  function httpsAddress(u) { u = String(u || ''); return /^https:\/\/[^\s]+$/i.test(u) ? u : ''; }
  function askHello(then) {
    S.hello = null;
    api('GET', '/api/hello').then(function (r) { S.hello = r.ok && r.data && typeof r.data === 'object' ? r.data : null; S.remote = !!(S.hello && S.hello.remote); then(S.hello); });
  }
  function connect() {
    if (S.remote) return supportConnect();
    var sc = S.scanned;
    // the PIN from a scanned QR code is known to be the PIN: not sent before hello has answered, nor over http:// while
    // owner codes are https-only (D79, D174)
    var pinScan = sc && sc.kind === 'pin' ? sc.value : null;
    var code = h('input', { class: 'text-input mono', id: 'joincode', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6,
      'aria-label': 'Code or Owner PIN (6 digits)', placeholder: '6 digit code', value: sc ? sc.value : '' });
    code.addEventListener('input', function () { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
    var name = h('input', { class: 'text-input', value: sc ? 'Phone' : 'My phone', 'aria-label': 'Name for this device', maxlength: 40 });
    var WRONG = { code: 'That code is wrong or has expired. Ask for a new one.', recovery: 'That recovery code is wrong or was used already.' };
    function join(secret, button, kind) {
      button.disabled = true;
      api('POST', '/api/pair', { pin: secret, name: name.value || 'device', tz: browserZone() }).then(function (r) {
        button.disabled = false;
        if (!r.ok) {
          var wait = r.data.retry_after ? ' Try again in ' + r.data.retry_after + ' seconds.' : '';
          // a 403 with an https address: the box takes owner codes over the secure connection only (D79, D81)
          var why = r.status === 403 && !r.data.https ? WRONG[kind || 'code'] : (r.data.error || 'Could not connect.');
          if (r.status === 403 && r.data.pin_replaced) why = 'This node takes the Owner PIN over https:// only. That PIN crossed the network in the clear, so the node made a new one. Use the new one at ' + (httpsAddress(r.data.https) || 'the node\'s https:// address') + '.';
          if (r.status === 403 && r.data.https && kind === 'recovery') why = 'This node takes owner codes over https:// only. Open ' + (httpsAddress(r.data.https) || 'the node\'s https:// address') + ' and type the code there; accept the browser\'s warning if this phone has not got the node\'s root certificate.';
          return say(why + wait, true);
        }
        S.scanned = null;
        code.value = '';                   // (nothing typed stays in the page once it has done its work)
        S.device = r.data.device;
        S.token = r.data.token;
        // the first Owner to pair on a node still on UTC set its time zone to this device's (J-129): said once
        var tzr = r.data.timezone;
        if (tzr && tzr.error) { S.msg = tzr.error + ' Set it on the Schedule page.'; S.msgErr = true; }
        else if (tzr) { S.msg = 'This node was on ' + tzr.was + '. Its time zone is now ' + tzr.zone + ', the one this device is in. Change it on the Schedule page.' + (tzr.warning ? ' ' + tzr.warning : ''); S.msgErr = !!tzr.warning; }
        start();
      });
    }
    var pinHttps = h('div', { class: 'hint', id: 'pinhttps', hidden: true });
    function pinNotSent() {
      var link = httpsAddress(S.hello && S.hello.https);
      pinHttps.textContent = 'This is the Owner PIN. Over http:// it is not sent: it would cross the network in the clear. ';
      if (link) pinHttps.appendChild(h('a', { id: 'pinhttpslink', href: link, text: 'Open ' + link }));
      else pinHttps.appendChild(document.createTextNode('Open the node\'s https:// address'));
      pinHttps.appendChild(document.createTextNode(' and use it there.'));
      pinHttps.hidden = false;
    }
    if (pinScan && S.hello && ownerHttpsOnly(S.hello)) pinNotSent();
    var codeButton = h('button', { class: 'btn on big', id: 'joinbtn', text: 'Join with code' });
    codeButton.addEventListener('click', function () {
      if (code.value.length !== 6) return say('Enter the 6 digit code shown on the screen.', true);
      if (pinScan && code.value === pinScan) {
        if (!S.hello) return askHello(function (hello) { if (hello) codeButton.click(); else say('Could not ask the node. Try again.', true); });
        if (ownerHttpsOnly(S.hello)) { pinNotSent(); return say('The PIN was not sent.', true); }
      }
      join(code.value, codeButton);
    });
    var scannedNote = sc ? h('div', { class: 'msg', id: 'scannednote', text: 'Code read from the QR code. Tap Join.' }) : null;
    return h('div', { class: 'shell' },
      h('div', { class: 'screen' },
        h('h1', { text: 'Connect to your node' }),
        h('p', { text: 'Scan the QR code on the screen, or type the code shown there. The node\'s owner types the 6 digit PIN in the same field. No internet needed.' }),
        scannedNote,
        window.mctlWebapp ? window.mctlWebapp.pairNote(h) : null,       // in an app window: why it asks again (D151)
        h('div', { class: 'k', text: 'Code or Owner PIN' }), code, pinHttps,
        h('label', { class: 'k', for: 'devname', text: 'Name for this device' }),
        (name.id = 'devname', name),
        codeButton,
        recoveryEntry(join),
        h('div', { id: 'msg', class: 'msg', role: 'status' }),
        h('div', { class: 'grow' }),
        h('div', { class: 'k', text: 'Connection lost? The node keeps playing. Reconnect any time.' })));
  }
  // "I have a recovery code" (D81), folded under the PIN, and the "Locked out?" help that names every way in.
  function recoveryEntry(join) {
    var code = h('input', { class: 'text-input mono', id: 'recoverycode', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', maxlength: 20,
      'aria-label': 'Recovery code', placeholder: 'XXXX-XXXX-XXXX' });
    code.addEventListener('input', function () { code.value = code.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20); });
    var go = h('button', { class: 'btn big', id: 'recoverybtn', text: 'Pair with recovery code' });
    go.addEventListener('click', function () {
      var bare = code.value.replace(/-/g, '');
      if (bare.length !== 12) return say('Type the 12 character code from your paper, like XXXX-XXXX-XXXX.', true);
      // the alphabet has no 0, O, 1, I or L: a code with one was misread, and the box would count it as a wrong guess
      if (/[01OIL]/.test(bare)) return say('Recovery codes never have 0, O, 1, I or L in them. Read the paper again.', true);
      join(code.value, go, 'recovery');
    });
    // While "Owner access only over the secure connection" is on, a code typed here over http:// would cross the
    // network in the clear before the box refused it: the page learns that from hello and offers the link instead.
    var waiting = h('div', { class: 'hint', id: 'recoverywait', text: 'One moment: asking the node how it takes owner codes.' });
    var entry = h('div', { id: 'recoveryentry', hidden: true }, h('div', { class: 'k', text: 'Owner: recovery code' }), waiting);
    var httpsOnly = false;
    function fill(hello) {
      if (!entry.isConnected && !entry.parentNode) return;
      while (entry.childNodes.length > 1) entry.removeChild(entry.lastChild);       // (the caption stays)
      if (!hello) {
        var again = h('button', { class: 'btn plain small', id: 'recoveryretry', text: 'Try again', onclick: function () {
          while (entry.childNodes.length > 1) entry.removeChild(entry.lastChild);
          entry.appendChild(waiting);
          askHello(fill);
        } });
        entry.appendChild(h('div', { class: 'hint', id: 'recoverywait' }, 'Could not ask the node. ', again));
        return;
      }
      httpsOnly = ownerHttpsOnly(hello);
      if (httpsOnly) {
        var link = httpsAddress(hello.https);
        entry.appendChild(h('div', { class: 'hint', id: 'recoveryhttps' },
          'This node takes owner codes over https:// only, so the code is not typed here: over http:// it would cross the network in the clear. ',
          link ? h('a', { id: 'recoveryhttpslink', href: link, text: 'Open ' + link }) : 'Open the node\'s https:// address',
          ' and type it there; accept the browser\'s warning if this phone has not got the node\'s root certificate.'));
      } else {
        entry.appendChild(code); entry.appendChild(go);
        if (!entry.hidden) code.focus();
      }
    }
    askHello(fill);
    var open = h('button', { class: 'btn plain small', id: 'recoverylink', text: 'I have a recovery code', 'aria-expanded': 'false', onclick: function () {
      entry.hidden = !entry.hidden; open.setAttribute('aria-expanded', entry.hidden ? 'false' : 'true'); if (!entry.hidden && code.parentNode) code.focus();
    } });
    var help = h('details', { class: 'fold', id: 'lockedout' }, h('summary', { class: 'k', text: 'Locked out?' }),
      h('div', { class: 'hint', text: 'If every owner phone is lost: a recovery code from the sheet the owner printed (above). ' +
        'Or, at the node, a USB stick with an empty file named nxlx-recover at its top: the node shows a fresh PIN on its own screen for 2 minutes, which works once (unless the owner switched that off). ' +
        'Or sudo nxlx-pin at a keyboard on the node. As the last resort a factory reset from the node\'s console removes every device and makes a new PIN (the clips can be kept).' }));
    return h('div', { class: 'recovery' }, open, entry, help);
  }
  // ---- remote support --------------------------------------------------
  // Support arriving through the support tunnel sees only this: the code the studio reads to them.
  function supportConnect() {
    var code = h('input', { class: 'text-input mono', id: 'supportcode', autocomplete: 'one-time-code', maxlength: 9, 'aria-label': 'Support code', placeholder: 'ABCD-2345' });
    code.addEventListener('input', function () { code.value = code.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 9); });
    var go = h('button', { class: 'btn on pri big', id: 'supportlogin', text: 'Sign in' });
    go.addEventListener('click', function () {
      if (code.value.replace(/-/g, '').length !== 8) return say('Type the 8 character code the studio reads to you.', true);
      go.disabled = true;
      api('POST', '/api/support/login', { code: code.value }).then(function (r) {
        go.disabled = false;
        if (!r.ok) return say(r.data.error || 'Could not sign in.', true);
        S.device = r.data.device; start();
      });
    });
    return h('div', { class: 'shell' }, h('div', { class: 'screen' },
      h('h1', { text: 'Remote support' }),
      h('p', { text: 'You reached this node through its support tunnel. Ask the studio for the support code shown in their panel (Setup > This node > Remote support) and type it here. It works only during their session.' }),
      h('label', { class: 'k', for: 'supportcode', text: 'Support code' }), code, go,
      h('div', { id: 'msg', class: 'msg', role: 'status' })));
  }
  // ---- the node's time zone (J-129) -----------------------------------------------------------------
  // The schedule runs on the node's local time. An Owner's browser says its own zone; when the node's differs, the panel
  // offers one tap to use the browser's (the node never changes it by itself once an Owner has confirmed it; the first
  // Owner to pair on a node still on UTC sets it at pairing, see join()).
  var tzInfo = null;           // GET /api/timezone (Owner): zone, confirmed, can_set, zones
  function browserZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } }
  function sameZone(a, b) { return a === b || (/^(Etc\/)?(UTC|UCT|Universal|Zulu)$/.test(a) && /^(Etc\/)?(UTC|UCT|Universal|Zulu)$/.test(b)); }
  function tzAsk() { return !!(tzInfo && tzInfo.can_set && can('full') && !(S.device && S.device.remote)); }
  var tzHide = false;          // "Not now" was pressed on this page (the choice is also kept in this browser, per pair of zones)
  function tzSkipped() { if (tzHide) return true; try { return localStorage.getItem('nxlx.tzskip') === tzInfo.zone + '>' + browserZone(); } catch (e) { return false; } }
  function tzMismatch() { var b = browserZone(); return tzAsk() && !!b && !!tzInfo.zone && !sameZone(b, tzInfo.zone); }
  function loadTz() {
    if (!S.device || !can('full') || S.device.remote) return Promise.resolve();
    return api('GET', '/api/timezone').then(function (r) {
      if (!r.ok) return;
      var had = JSON.stringify([tzInfo && tzInfo.zone, tzInfo && tzInfo.can_set]);
      tzInfo = r.data;
      if (had !== JSON.stringify([tzInfo.zone, tzInfo.can_set]) && tzMismatch() && !tzSkipped()) whenFree('render', render);
    });
  }
  function tzSet(zone, after) {
    return act('POST', '/api/timezone', { zone: zone }, function (d) {
      tzInfo = d;
      say(d.warning || ('Node time zone set to ' + zone + '.'), !!d.warning);
      if (after) after(d); else render();
    });
  }
  // A visit from the new panel (D163): one way back to it, for that visit only. A session of the classic panel opened
  // any other way has no such line.
  function visitBanner() {
    if (!S.visit) return null;
    return h('div', { class: 'support-banner visit-banner', id: 'visitbar', role: 'status' },
      h('span', { text: 'Opened from the new panel.' }),
      h('a', { class: 'btn small', id: 'visitback', href: '/next.html#setup', text: 'Back to the new panel', onclick: visitLeave }));
  }
  // Came from the new panel in this tab: back in this tab's history to where it was, past this visit's own steps,
  // rather than a new step on top (and the address itself if the history has no such step)
  function visitLeave(e) {
    if (!S.visitBack) return;
    e.preventDefault();
    S.visitLeaving = true;
    visitStep();
  }
  function visitStep() {
    clearTimeout(S.visitTimer);
    S.visitTimer = setTimeout(function () { location.href = '/next.html#setup'; }, 1500);
    history.back();
  }
  window.addEventListener('pagehide', function () { clearTimeout(S.visitTimer); S.visitLeaving = false; });
  function tzBanner() {
    if (!tzMismatch() || tzSkipped()) return null;
    var b = browserZone();
    return h('div', { class: 'support-banner tz-banner', id: 'tzprompt', role: 'status' },
      h('span', { id: 'tzprompttext', text: 'This node is on ' + tzInfo.zone + ', your device is on ' + b + '. Use ' + b + '?' }),
      h('span', { class: 'row' },
        h('button', { class: 'btn small', id: 'tzuse', text: 'Use ' + b, onclick: function () { tzSet(b); } }),
        h('button', { class: 'btn small', id: 'tzskip', text: 'Not now', onclick: function () {
          // the node is told its zone stands (it then never changes it at a pairing); this browser also stops asking
          act('POST', '/api/timezone', { keep: true }, function (d) {
            tzInfo = d;
            if (d.warning) say(d.warning, true);
          });
          try { localStorage.setItem('nxlx.tzskip', tzInfo.zone + '>' + b); } catch (e) { /* kept for this visit only */ }
          tzHide = true;
          render();
        } })));
  }
  function minutesText(m) {
    var a = Math.abs(m), hrs = Math.floor(a / 60), rest = a % 60;
    return (hrs ? hrs + ' h' : '') + (hrs && rest ? ' ' : '') + (rest ? rest + ' min' : '');
  }
  function mins(sec) { return sec >= 120 ? Math.round(sec / 60) + ' min' : Math.max(0, sec) + ' s'; }
  function supportBanner() {
    var s = S.status && S.status.support;
    if (!s || !s.active) return null;
    var mine = S.device && S.device.remote;
    return h('div', { class: 'support-banner', id: 'supportbanner', role: 'status' },
      h('span', { id: 'supportleft', text: (mine ? 'You are connected as remote support' : 'Remote support session is open') + ' · ' + mins(s.seconds_left) + ' left' }),
      can('live') ? h('button', { class: 'btn small', id: 'supportstopbar', text: mine ? 'End session' : 'Stop',
        onclick: function () { act('POST', '/api/support/stop', {}, function () { poll(); setTimeout(render, 300); }); } }) : null);
  }
  var supportForm = null;   // survives redraws while typing the settings
  var supportAdv = false;   // whether "Advanced: support server settings" is open
  // Remote support. Staff see the state, how long, what support may do and one button. The support server, this
  // box's key and the list of past sessions are the owner's, under Advanced.
  // D84: said before the owner starts a session, in two short lists. The box holds the same two lists
  // (support.REMOTE_DENY and REMOTE_OWNER_OPENED); these are their words for the owner.
  function supportReach() {
    function list(id, title, items) {
      return h('div', { class: 'fieldwrap', id: id }, h('div', { class: 'field', text: title }), h('ul', { class: 'hint' }, items.map(function (t) { return h('li', { text: t }); })));
    }
    return h('div', { class: 'list sp', id: 'supportreach' },
      list('supportcan', 'With "Everything", support can', [
        'play, mix and change every setting you can change, and restart the node',
        'install an update signed by a key this node trusts, and load a settings file',
        'point the node at other machines: nodes in step, projector addresses, streams, and what the schedule and power-up play. These stay after the session, so read the list of what support did afterwards',
        'add and remove looks, lock and open guest controls',
        'remove a guest\'s or an operator\'s device',
        'see and renew the OSC key, and choose where the node sends its state (make a new key afterwards: support knows the one it saw)']),
      list('supportcannot', 'Support can never, whatever you choose', [
        'pair a device, make a code, a link or an invitation, or see or change the PIN',
        'remove an owner\'s device, or touch your recovery codes and the secure connection',
        'start a session, make one longer, or change these support settings',
        'confirm a change of the network: you confirm it here, which shows you can still reach the node',
        'let OSC in from a network outside the building, or set a controller button that shows an access code',
        'switch the NDI input on, or touch the NDI discovery server on this node',
        'switch the node off, or reset it to factory settings']),
      h('div', { class: 'hint', text: 'Everything support does is listed afterwards under Advanced, Recent sessions, with what it was refused. A copy of your settings from before support\'s first settings file is kept on the node. With "Play and mix only" or "Watch only", support can do no more than that.' }));
  }
  function supportCard() {
    var body = h('div', { class: 'list sp', id: 'supportbody' }, h('div', { class: 'hint', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'supportcard' }, h('h2', { text: 'Remote support' }), body);
    var timer = null;
    function refresh() { api('GET', '/api/support').then(function (r) { if (card.isConnected && r.ok) { if (asking(body)) { timer = setTimeout(refresh, 5000); return; } if (held('support', refresh)) return; draw(r.data); } }); }
    function post(path, b) { return act('POST', path, b, function (data) { say(''); draw(data); poll(); }); }
    var ROLES = { full: 'check and change everything', live: 'play and mix only', view: 'watch only' };
    function draw(d) {
      clearTimeout(timer);
      body.textContent = '';
      if (d.active) timer = setTimeout(refresh, 5000);
      if (!d.config) {        // support itself, or a device without full access
        body.appendChild(h('div', { class: 'state', id: 'supportline', text: d.active ? 'A support session is open, ' + mins(d.seconds_left) + ' left.' : 'No support session is open.' }));
        return;
      }
      var c = d.config;
      body.appendChild(h('div', { class: 'state', id: 'supportline', text: d.active ? 'A support session is open, ' + mins(d.seconds_left) + ' left. Support may ' + ROLES[d.role] + '.' :
        !c.allowed ? 'Remote support is off. Nothing can reach this node from outside until you switch it on above and start a session.' :
        d.configured ? 'Ready. No session is open, and nothing can reach this node until you start one.' : 'Switched on, but not set up yet.' }));
      var last = (d.log || [])[0];
      if ((d.log || []).some(function (e) { return e.ended && e.osc_key; })) body.appendChild(h('div', { class: 'hint warn', id: 'supportoldkey', role: 'status',
        text: 'In an earlier session support was shown the OSC key, or made a new one, so support knows it. Make a new key now: Setup > OSC, "A key in the address", Make a new key. Then put the new key into your TouchOSC layout.' }));
      var lastN = last ? (last.always || []).length + (last.always_dropped || 0) + (last.major || []).length + (last.major_more || 0) : 0, lastNo = last ? (last.major || []).filter(function (x) { return /^was refused /.test(x.what); }).length : 0;
      if (last && last.ended && !d.active && (lastN || (last.did || []).length)) body.appendChild(h('div', { class: 'state', id: 'supportlastdid',
        text: 'The last session is over. What support did in it is listed under Advanced, Recent sessions: ' + plural(lastN - lastNo, 'change') + ' worth reading' +
          (lastNo ? ', ' + plural(lastNo, 'thing') + ' support tried and was refused' : '') + ', and routine use.' }));
      if (d.available === false) body.appendChild(h('div', { class: 'hint warn', id: 'supportwhy', text: 'It cannot start on this node: ' + (d.why || 'a part it needs is missing') + '. Tell whoever looks after the node.' }));
      if (d.active) {
        body.appendChild(h('div', { class: 'hint', text: 'Read this code to your support contact. They open http://' + d.address + '/ through the support connection and type it.' }));
        body.appendChild(h('div', { class: 'support-code', id: 'supportcodeshow', text: d.code }));
        body.appendChild(h('div', { class: 'state', id: 'supportstate', text: (d.connected ? 'Connected to the support server' : 'Waiting for the support server...') +
          ' · support signed in ' + d.logins + ' of ' + d.max_logins + ' times' }));
        var ext = h('select', { class: 'text-input', id: 'supportextend' }, d.durations.map(function (m) { return h('option', { value: String(m), text: m + ' minutes from now', selected: m === 60 }); }));
        body.appendChild(h('div', { class: 'fieldwrap' }, h('label', { class: 'field', for: 'supportextend', text: 'Change how long it stays open' }),
          h('div', { class: 'row' }, ext, h('button', { class: 'btn', id: 'supportextendbtn', text: 'Set time', onclick: function () { post('/api/support/extend', { minutes: +ext.value }); } }))));
        body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'supportstop', text: 'Stop the session now', onclick: function () { post('/api/support/stop', {}); } })));
        return;
      }
      if (c.allowed && d.configured) {
        var dur = h('select', { class: 'text-input', id: 'supportminutes' }, d.durations.map(function (m) { return h('option', { value: String(m), text: m < 60 ? m + ' minutes' : (m / 60) + ' hour' + (m > 60 ? 's' : ''), selected: m === 60 }); }));
        var role = h('select', { class: 'text-input', id: 'supportrole' },
          [['full', 'Everything: support can check and change settings'], ['live', 'Play and mix only'], ['view', 'Watch only']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        body.appendChild(h('div', { class: 'hint', text: 'Start a session when support asks for one. It closes by itself when the time is up, and you can stop it at any moment.' }));
        body.appendChild(supportReach());
        body.appendChild(labelled('How long', dur));
        body.appendChild(labelled('What support may do', role));
        body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'supportstart', text: 'Start support session', onclick: function (e) {
          e.target.disabled = true; e.target.textContent = 'Connecting...';
          post('/api/support/start', { confirm: 'start', minutes: +dur.value, role: role.value }).then(function (r) { if (!r.ok) draw(d); });
        } })));
      } else if (c.allowed) {
        body.appendChild(h('div', { class: 'hint warn', id: 'supportnotset', text: 'Not set up yet. The owner fills in the support server under Advanced.' }));
      }
      // Advanced: the support server (filled in once, at the studio), this box's key, past sessions
      var f = supportForm || { endpoint: c.endpoint, server_key: c.server_key, address: c.address, network: c.network };
      var fields = [['endpoint', 'Support server', 'support.example.com:51820', 'Its name or address, a colon, and its port.'],
        ['server_key', 'Support server key', '', 'The 44 characters your support team gave you.'],
        ['address', 'This node on the support network', '10.77.0.5', 'The address your support team gave this node.'],
        ['network', 'Support network', '10.77.0.0/24', 'The range support connects from. The address above must be inside it.']];
      var inputs = {}, inner = h('div', { class: 'list sp' });
      var bar = saveBar('supportsave', 'Save changes', function () {
        var b = {}; fields.forEach(function (x) { b[x[0]] = inputs[x[0]].value.trim(); });
        api('POST', '/api/support/config', b).then(function (r) {
          if (!r.ok) return bar.say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
          supportForm = null; draw(r.data); poll(); say('Saved');
          var out = document.getElementById('supportsaveresult');
          if (out) out.textContent = 'Saved';
        });
      });
      fields.forEach(function (x) {
        inputs[x[0]] = h('input', { class: 'text-input mono', id: 'support-' + x[0], placeholder: x[2], value: f[x[0]] || '', autocomplete: 'off' });
        inputs[x[0]].addEventListener('input', function () { supportForm = supportForm || Object.assign({}, f); supportForm[x[0]] = inputs[x[0]].value; bar.dirty(true); });
        inner.appendChild(labelled(x[1], inputs[x[0]], x[3]));
      });
      inner.appendChild(bar.el);
      bar.dirty(!!supportForm);
      if (d.public_key) {
        var key = h('input', { class: 'text-input mono', id: 'supportkey', readonly: true, value: d.public_key });
        inner.appendChild(h('div', { class: 'fieldwrap' }, h('label', { class: 'field', for: 'supportkey', text: 'This node\'s key' }),
          h('div', { class: 'row' }, key, h('button', { class: 'btn', text: 'Copy', onclick: function () {
            key.select(); (navigator.clipboard ? navigator.clipboard.writeText(d.public_key) : Promise.reject()).then(function () { say('Key copied.'); }, function () { say('Select the key and copy it.'); });
          } })),
          h('div', { class: 'hint', text: 'Give it to your support team once, so their server knows this node.' })));
      }
      if (d.log && d.log.length) {
        inner.appendChild(h('div', { class: 'field', text: 'Recent sessions' }));
        d.log.slice(0, 5).forEach(function (e) {
          inner.appendChild(h('div', { class: 'item' }, h('span', { text: new Date(e.started * 1000).toLocaleString() + ' · ' + e.by + ' · ' + e.minutes + ' min · ' + e.role +
            (e.ended ? ' · ' + (e.reason || 'ended') + ' · ' + (e.logins || 0) + ' sign-ins' : '') })));
          // D84: what support did in that session, in the box's own words. First the lines that matter whatever else
          // was done (what the opened routes changed, an update or a settings file, a device removed, and everything
          // support was refused); then routine use, one line per kind of request with a count.
          function line(x) {
            var some = x.some && x.some.length ? ': ' + x.some.join(', ') + (x.n > x.some.length ? ' and ' + plural(x.n - x.some.length, 'other') : '') : '';
            return h('li', { text: new Date(x.at * 1000).toLocaleTimeString() + ' \u00b7 support ' + x.what + some + (x.n > 1 ? ' (' + x.n + ' times)' : '') });
          }
          // first of all, and never pushed out by anything else: an update, a settings file, a device removed
          if (e.always && e.always.length) inner.appendChild(h('ul', { class: 'hint supportdid supportalways' }, e.always.map(line)
            .concat(e.always_dropped ? [h('li', { class: 'warn', text: 'There were ' + plural(e.always_dropped, 'more line') + ' of this kind between the first and the last shown here. The node\'s journal has them.' })] : [])));
          if (e.major && e.major.length) inner.appendChild(h('ul', { class: 'hint supportdid supportmajor' }, e.major.map(line)
            .concat(e.major_more ? [h('li', { class: 'warn', text: 'This list is full: ' + plural(e.major_more, 'more line') + ' of this kind are not shown. The node\'s journal has them.' })] : [])));
          if (e.did && e.did.length) inner.appendChild(h('ul', { class: 'hint supportdid' }, e.did.map(line)
            .concat(e.did_more ? [h('li', { text: 'and ' + plural(e.did_more, 'more kind') + ' of routine request not listed here; the node\'s journal has them' })] : [])));
        });
      }
      var adv = h('details', { class: 'fold', id: 'supportadv', open: supportAdv }, h('summary', { text: 'Advanced: support server settings' }), inner);
      adv.addEventListener('toggle', function () { supportAdv = adv.open; });
      body.appendChild(adv);
    }
    refresh();
    return card;
  }

  // ---- live -----------------------------------------------------------
  // A pad that holds a generator shader instead of a clip (D73): `file` is empty, `shader` names the shader's file
  // and `preset` may stand beside it. Everything the pads know of such a pad is in these three functions and in
  // padKinds below; padButton, live and sheet only call them.
  function padShader(pad) { return !pad.file && typeof pad.shader === 'string' && pad.shader ? pad.shader : ''; }
  function padShaderName(pad) { return padShader(pad).replace(/\.fs$/, ''); }
  function padShaderNice(id) { return window.mctlShaders && window.mctlShaders.nice ? window.mctlShaders.nice(id) : String(id || '').replace(/\.fs$/, ''); }
  // A pad that holds an NDI source (D62): `file` is empty and `ndi` is the source's id, nothing else. The names come
  // beside the banks (`ndi` in the answer of /api/pads) for everyone above a guest; a guest gets none and sees such
  // a pad as not available. Everything the pads know of such a pad is in these functions and in padKinds.
  function padsGot(d) { S.banks = d.banks; S.padNdi = d.ndi || {}; S.padRender = d.render || {}; }
  // A pad that holds a render cue (D94): `file` empty and `render` the cue ({node, address, args, show}). The node's name
  // comes beside the banks (`render`); a guest gets none and sees the pad as the Operator's.
  function padRender(pad) { return !pad.file && !padShader(pad) && !padNdi(pad) && pad.render && typeof pad.render === 'object' && /^[0-9a-f]{8}$/.test(pad.render.node || '') ? pad.render : null; }
  function padRenderName(cue) { var r = (S.padRender || {})[cue.node]; return r && r.name ? r.name : 'Render node'; }
  var RENDER_PAD_GUEST = 'This pad cues a render node. Ask an operator to start it.';
  function padNdi(pad) { return !pad.file && !padShader(pad) && typeof pad.ndi === 'string' && /^[0-9a-f]{12}$/.test(pad.ndi) ? pad.ndi : ''; }
  function padNdiName(id) { var r = (S.padNdi || {})[id]; return r && r.name ? r.name : 'NDI source'; }
  function padNdiHost(from) { return String(from || '').replace(/:[0-9]{1,5}$/, '').replace(/^\[|\]$/g, '').toLowerCase(); }
  var NDI_PAD_GUEST = 'This pad plays an NDI source. Ask an operator to start it.';
  var NDI_PAD_NOTE = 'A pad follows a sender\'s name at one machine\'s address, not the sender itself. Anyone on the network can announce a name, and an address can change hands. On a network you do not control, give the sender\'s address under NDI input.';
  function padPlaying(pad, pl) {
    if (padNdi(pad)) return !!pl.ndi && pl.ndi_id === padNdi(pad);
    // a shader pad is the one playing while its shader is on with the preset the pad starts it with (a pad without
    // one starts the preset called default, or none), and not while Vibes shows that shader: that is nobody's pad
    if (padShader(pad)) {
      var got = String(pl.shader_preset || '').toLowerCase(), want = String(pad.preset || '').toLowerCase();
      return typeof pl.shader === 'string' && pl.shader === padShaderName(pad) && !pl.vibes && (want ? got === want : got === '' || got === 'default');
    }
    return !!(pl.path && pad.file && base(pl.path) === pad.file);
  }
  // A shader pad whose shader the box's graphics chip refused (D73): said where the pads are, in one line under
  // them, and marked on the pad. A controller's tap is answered before the chip has looked, so its refusal has no
  // answer to ride on; the box's status carries the last refusal (player.shader_refused) until that shader shows.
  function padRefusal(pads, pl) {
    var r = pl.shader_refused, n = pl.ndi_refused, line = document.getElementById('padrefused');
    var held = !!(r && (S.banks || []).some(function (b) { return (b.pads || []).some(function (p) { return padShader(p) === r.id; }); }));
    var heldNdi = !!(n && (S.banks || []).some(function (b) { return (b.pads || []).some(function (p) { return padNdi(p) === n.id; }); }));
    ((S.banks[S.bank] || {}).pads || []).forEach(function (p, i) {
      if (pads.children[i]) pads.children[i].classList.toggle('refused', (held && padShader(p) === r.id) || (heldNdi && padNdi(p) === n.id));
    });
    if (!held && !heldNdi) { if (line && line.parentNode) line.parentNode.removeChild(line); return; }
    if (!line) {
      line = h('div', { class: 'hint warn', id: 'padrefused', role: 'status' });
      pads.parentNode.insertBefore(line, pads.nextSibling);
    }
    var text = [held ? 'A pad\'s shader was not shown. ' + String(r.message || '').replace(/^the player refused /, 'The node refused ') : '',
      heldNdi ? 'A pad\'s NDI source was not shown. ' + ndiSentence(String(n.message || '')) : ''].filter(Boolean).join(' ');
    if (line.textContent !== text) line.textContent = text;
  }
  function padButton(bank, index, pad) {
    var held = padShader(pad), src = padNdi(pad), cue = padRender(pad);
    var na = !!(src || cue) && !can('live') && !S.editing;        // an NDI or render pad is the Operator's: a guest sees it as not available
    var playing = padPlaying(pad, (S.status && S.status.player) || {});
    var label = pad.label || (pad.file ? pad.file.replace(/\.[^.]+$/, '') : held ? padShaderNice(held) : src ? padNdiName(src) : cue ? padRenderName(cue) + (cue.address ? ' ' + cue.address : '') : 'Empty');
    var from = src && (S.padNdi || {})[src] ? (S.padNdi[src].from || '') : '';
    var b = h('button', { class: 'pad' + (playing ? ' on' : '') + (pad.file || held || src || cue ? '' : ' empty') + (held ? ' shader' : '') + (src ? ' shader ndi' : '') + (cue ? ' shader render' : '') + (na ? ' na' : ''),
      'aria-pressed': playing ? 'true' : 'false', 'aria-disabled': na ? 'true' : null, 'data-pad': index,
      title: cue ? (na ? RENDER_PAD_GUEST : 'Render cue to ' + padRenderName(cue) + (cue.address ? ': ' + cue.address : '') + (cue.show ? ', then its picture' : '')) : held ? 'Shader: ' + padShaderNice(held) + (pad.preset ? ', preset ' + pad.preset : '') : src ? (na ? NDI_PAD_GUEST : 'NDI source: ' + padNdiName(src) + (from ? ', from ' + from : '')) : null },
      h('span', { class: 'n', text: (index + 1 < 10 ? '0' : '') + (index + 1) }, held ? h('span', { class: 'padkind', text: 'Shader' }) : src ? h('span', { class: 'padkind', text: na ? 'Operator' : 'NDI' }) : cue ? h('span', { class: 'padkind', text: na ? 'Operator' : 'Render' }) : null), h('span', { class: 't', text: label }));
    b.addEventListener('click', function () {
      if (S.editing && canOp()) return openSheet(bank, index);
      if (!pad.file && !held && !src && !cue) return say(canOp() ? 'Empty pad. Tap "Edit pads" to assign a clip, a shader, an NDI source or a render cue.' : 'Empty pad.', true);
      if (src && !can('live')) return say(guestsLocked() ? LOCKED_TEXT : NDI_PAD_GUEST, true);     // never sent: the box refuses a guest an NDI pad (D80)
      if (cue && !can('live')) return say(guestsLocked() ? LOCKED_TEXT : RENDER_PAD_GUEST, true);     // never sent: the box refuses it to a guest (D94)
      // Play to (D101): with another source chosen, the pad's clip goes there, and on the New renderer a shader pad's
      // shader (D106 step d); the box refuses anything else in plain words (an NDI source and a render cue play on
      // Source 1, and a shader too on classic)
      if (S.playTo > 1 && canOp()) return playToSource({ pad: [bank, index] }, S.playTo, pad.label || pad.file || 'the pad');
      if (cue && !cue.show) return act('POST', '/api/play', { pad: [bank, index] }, function () { say('Cue sent to ' + padRenderName(cue) + ' (OSC has no reply).'); });
      if (canGuest()) return guestSend('/api/play', { pad: [bank, index] }, '', b);
      if (!can('live')) return say(guestsLocked() ? LOCKED_TEXT : 'This device can watch only.', true);
      if (!src) return act('POST', '/api/play', { pad: [bank, index] }, function () { say(''); poll(); });
      if (b.classList.contains('busy')) return;         // a source takes seconds to connect: one press at a time, and the pad says so
      b.classList.add('busy'); say('Connecting to ' + padNdiName(src) + '...');
      api('POST', '/api/play', { pad: [bank, index] }).then(function (r) {
        b.classList.remove('busy');
        say(r.ok ? '' : ndiSentence(r.data.error || 'the source could not be shown'), !r.ok); poll();
      });
    });
    return b;
  }
  // The one fade button (D75): a press fades out, the next fades in; the box decides which from what the screen is
  // doing (POST /api/fade), so the button is right whoever started the fade. fadeShow() gives it its words and, while
  // the picture goes down and while it is black from a fade, the class "flash" (the style flashes it, or holds it
  // steady and inverted for someone who asked for less motion). Every place that draws a fade button draws this one.
  function fadeButton(cls, enabled) {
    var b = h('button', { class: cls, id: 'fade', 'data-cls': cls, text: 'Fade out', disabled: !enabled, onclick: function () { act('POST', '/api/fade', { seconds: 2 }, poll); } });
    fadeShow(b, S.status && S.status.mix);
    return b;
  }
  function fadeShow(b, mix) {
    if (!b) return;
    var fade = mix && mix.fade, down = fade === 'out' || !!(mix && mix.blackout);
    var cls = b.getAttribute('data-cls') + (fade === 'out' ? ' flash' : fade === 'in' ? ' on' : '');
    if (b.className !== cls) b.className = cls;
    var text = down || fade === 'in' ? 'Fade in' : 'Fade out';
    if (b.textContent !== text) b.textContent = text;
    b.setAttribute('aria-label', fade === 'out' ? 'Fade in (the picture is faded out)' : fade === 'in' ? 'Fade in (fading in now)' : text);
  }
  // ---- sources (D101) ----------------------------------------------------
  // Sources 2 and up are clip layers of the New renderer beside the player's own picture (Source 1); the mapping
  // chooses which one each surface shows. A play to one is a cut, with no sound.
  function playToSource(body, k, what) {
    return act('POST', '/api/play', Object.assign({ source: k }, body), function (r) {
      say('Source ' + k + ' plays ' + (r.playing || what) + (r.warning ? ': ' + r.warning : '.'));
      sourcesSeen(null);
    });
  }
  // How many sources the box has (GET /api/sources), asked when the pads or the mapping are drawn; the pads are
  // drawn again only when the number changes. A box without them (classic) has one, and no Play to is shown.
  function sourcesSeen(data) {
    if (data) {
      var n = data.count || 1, was = S.sourceCount || 1;
      S.sourceCount = n;
      if (S.playTo > n) S.playTo = 1;
      if (n !== was && document.getElementById('pads')) redrawPart('pads');
      if (S.mapSources) S.mapSources(n);         // the mapping card's Shows follows too (review of #153)
      return;
    }
    if (!canOp()) return;
    api('GET', '/api/sources').then(function (r) { if (r.ok) sourcesSeen(r.data); });
  }
  function playToRow() {
    var n = S.sourceCount || 1;
    if (!canOp() || n < 2) return null;
    var choices = []; for (var k = 1; k <= n; k++) choices.push(k);
    var pick = h('select', { class: 'text-input', id: 'playto', 'aria-label': 'Play the pads to' }, choices.map(function (k) {
      return h('option', { value: String(k), text: 'Source ' + k + (k === 1 ? ' (the player)' : ''), selected: k === (S.playTo || 1) });
    }));
    pick.addEventListener('change', function () { S.playTo = +pick.value; });
    return h('div', { class: 'row', id: 'playtorow' }, h('span', { class: 'k', text: 'Play to' }), pick,
      h('span', { class: 'hint grow', text: 'Source 1 is what plays as always. A clip pad sent to another source (or a shader pad, on the New renderer) shows on the surfaces that show it (Projection mapping).' }));
  }
  function sourcesCard() {
    var body = h('div', { class: 'list', id: 'srclist' }, h('div', { class: 'hint', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'mapsources' }, h('div', { class: 'k', text: 'Sources' }), body);
    var timer = null, chosen = {};          // the clip chosen for each source survives the strip's redraws
    // The New renderer's chains (D106 step e): what each source's effect slots hold, and the libraries to choose
    // from, asked with the strip. On classic, or a player without chains, `chain.available` is false and the strip
    // is as it was.
    // `opened`: the advanced sections opened or closed by hand, kept over the redraws; `sliding`: an amount being
    // dragged, which a redraw would take out of the hand (the strip waits for its release)
    var chain = null, lib = { effects: null, shaders: null, at: 0 }, opened = {}, sliding = null;
    function libraries() {
      // Asked again after a minute, and sooner (10 s) when the chain names something the lists do not have: an
      // upload since. (With the Shaders module off both answer with an error, and nothing is offered.)
      var age = Date.now() - lib.at;
      var missing = lib.effects && (chain.chains || []).some(function (c) {
        return !(c.slot === 0 ? lib.shaders : lib.effects).some(function (x) { return x.id === c.id; }); });
      if (lib.effects && age < 60000 && !(missing && age > 10000)) return Promise.resolve();
      return Promise.all([api('GET', '/api/effects'), api('GET', '/api/shaders')]).then(function (rs) {
        lib.effects = rs[0] && rs[0].ok ? (rs[0].data.effects || []).filter(function (x) { return !x.error; }) : [];
        lib.faster = !!(rs[0] && rs[0].ok && rs[0].data.faster);          // "Allow faster than the flash limit": a flashing filter is offered only with it (J-128)
        lib.shaders = rs[1] && rs[1].ok ? (rs[1].data.shaders || []).filter(function (x) { return !x.error; }) : [];
        lib.at = Date.now();
      });
    }
    function load() {
      clearTimeout(timer);
      api('GET', '/api/sources').then(function (r) {
        if (!card.isConnected && card.dataset.shown) return;            // the page was left: nothing more is asked
        card.dataset.shown = '1';
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', text: r.data.error || 'Not available' })); return; }
        timer = setTimeout(function () { if (card.isConnected) load(); }, 4000);
        // the chains only where there are sources to hold them: classic (one source) is asked nothing more
        (r.data.count >= 2 ? api('GET', '/api/effects/chain') : Promise.resolve(null)).then(function (c) {
          chain = c && c.ok && c.data.available ? c.data : null;
          sourcesSeen(r.data);
          (chain ? libraries() : Promise.resolve()).then(function () {
            if (sliding && sliding.isConnected) return;                 // an amount in the hand: drawn again next time
            sliding = null;
            keepCursor(body, function () { fill(r.data); });
          });
        });
      });
    }
    // One effect slot of a source: the effect in it (or a choice of one), On, Off, and its amount while it is on.
    function slotRow(k, slot) {
      var on = (chain.chains || []).filter(function (c) { return c.source === k && c.slot === slot; })[0];
      var id = 'srcfx-' + k + '-' + slot;
      // the one chosen by hand stays chosen over the redraws until it is put on (or another is)
      var pick = h('select', { class: 'text-input', id: id, 'aria-label': 'Effect ' + slot + ' of Source ' + k },
        lib.effects.map(function (e) { return h('option', { value: e.id, text: (e.name || e.id) + (e.flashes ? ' (flashes)' : ''), disabled: !!e.flashes && !lib.faster,
          selected: chosen[id] ? chosen[id] === e.id : !!on && on.id === e.id }); }));
      var flashes = function (v) { return lib.effects.some(function (e) { return e.id === v && e.flashes; }); };
      var warn = h('span', { class: 'msg err', id: id + '-warn', hidden: !(lib.faster && flashes(pick.value)),
        text: 'This one flashes. Flashing light can trigger seizures in people who are sensitive to it: do not use it where someone may be.' });
      pick.addEventListener('change', function () { chosen[id] = pick.value; warn.hidden = !(lib.faster && flashes(pick.value)); });
      var row = h('span', { class: 'row', id: id + '-row' }, h('span', { class: 'k', text: slot === 1 ? 'Effect' : 'Effect ' + slot }), pick,
        h('button', { class: 'btn small', id: 'srcfxon-' + k + '-' + slot, text: on ? 'Change' : 'On', disabled: !lib.effects.length, onclick: function () {
          act('POST', '/api/effects/chain', { source: k, slot: slot, id: pick.value }, function (d) { delete chosen[id]; say(d && d.warning ? d.warning : 'Source ' + k + ': ' + pick.value + ' is on.', !!(d && d.warning)); load(); });
        } }),
        h('button', { class: 'btn small', id: 'srcfxoff-' + k + '-' + slot, text: 'Off', disabled: !on, onclick: function () {
          act('POST', '/api/effects/chain', { source: k, slot: slot, off: true }, function () { say('Source ' + k + ': the effect is off.'); load(); });
        } }));
      row.appendChild(warn);
      if (on) {
        var amt = h('input', { type: 'range', min: '0', max: '1', step: '0.01', id: 'srcfxamt-' + k + '-' + slot, 'aria-label': 'Amount of effect ' + slot + ' of Source ' + k,
          value: String(on.controls && typeof on.controls.amount === 'number' ? on.controls.amount : 1) });
        amt.addEventListener('input', function () { sliding = amt; });
        amt.addEventListener('change', function () { sliding = null; act('POST', '/api/effects/chain', { source: k, slot: slot, controls: { amount: +amt.value } }); });
        row.appendChild(amt);
      }
      return row;
    }
    // What a source may hold beside its clip on the New renderer: a shader as its picture (Sources 2 and up), one
    // effect, and (advanced, the owner's to see: D74 had one effect) two more after it. The box says which slots a
    // source has (slot 0 is the shader that is its picture, never an effect) and whether Effects and Shaders are on.
    function chainRows(k, x) {
      var out = [], slots = (chain.slots && chain.slots[k]) || [];
      var gen = (chain.chains || []).filter(function (c) { return c.source === k && c.slot === 0; })[0];
      if (slots.indexOf(0) >= 0 && chain.shaders !== false && lib.shaders.length) {
        var pid = 'srcshader-' + k, playing = gen ? gen.id : x.shader;
        var sp = h('select', { class: 'text-input', id: pid, 'aria-label': 'Shader for Source ' + k },
          lib.shaders.map(function (s) { return h('option', { value: s.id, text: s.name || s.id, selected: chosen[pid] ? chosen[pid] === s.id : playing === s.id }); }));
        sp.addEventListener('change', function () { chosen[pid] = sp.value; });
        out.push(h('span', { class: 'row', id: pid + '-row' }, h('span', { class: 'k', text: 'Shader' }), sp,
          h('button', { class: 'btn small', id: 'srcshaderplay-' + k, text: 'Play', onclick: function () {
            var want = sp.value;
            playToSource({ shader: want }, k, want).then(function () { if (chosen[pid] === want) delete chosen[pid]; load(); });
          } })));
      }
      if (chain.effects === false) return out;            // Effects off: a shader may still be a source's picture
      if (slots.indexOf(1) >= 0) out.push(slotRow(k, 1));
      var after = slots.filter(function (s) { return s >= 2; });
      if (!after.length) return out;
      var summary = h('summary', { text: k > 1 ? 'More effects (advanced)' : 'More effects after the Effect (advanced)' });
      var more = h('details', { class: 'srcmore', id: 'srcmore-' + k }, summary,
        h('div', { class: 'hint', text: k > 1 ? 'Effects run in order: Effect, then 2, then 3, each over what the one before made.'
          : 'Source 1\'s first effect is the one under Effect. These run after it, in order.' }));
      after.forEach(function (s) { more.appendChild(slotRow(k, s)); });
      // open where one of them is on, or as it was left by hand (kept over the strip's redraws: the review of #172)
      more.open = k in opened ? opened[k] : (chain.chains || []).some(function (c) { return c.source === k && c.slot >= 2; });
      summary.addEventListener('click', function () { opened[k] = !more.open; });
      out.push(more);
      return out;
    }
    function fill(d) {
      body.textContent = '';
      if (d.count < 2) {
        body.appendChild(h('div', { class: 'hint', id: 'srcclassic', text: 'Sources 2 and up need the New renderer (Setup > Renderer). The classic player has Source 1 only: every surface shows it.' }));
        return;
      }
      var clips = (S.media || []).filter(function (n) { return /\.(mp4|mkv|mov|avi|webm|m4v|mpg|mpeg|ts|wmv|png|jpe?g|gif|bmp|webp)$/i.test(n); });
      d.sources.forEach(function (x) {
        var k = x.source, what = x.idle ? 'nothing' : (x.name || 'something') + (x.height ? ' (' + x.height + 'p)' : '');
        var row = h('div', { class: 'item', id: 'src-' + k }, h('span', { class: 'grow', id: 'srcnow-' + k, text: 'Source ' + k + ': ' + what + (k === 1 ? ' (the player: Play and Stop)' : '') }));
        if (k > 1) {
          var pick = h('select', { class: 'text-input', id: 'srcclip-' + k, 'aria-label': 'Clip for Source ' + k },
            clips.map(function (n) { return h('option', { value: n, text: n, selected: n === chosen[k] }); }));
          pick.addEventListener('change', function () { chosen[k] = pick.value; });
          row.appendChild(h('span', { class: 'row' }, pick,
            h('button', { class: 'btn small', id: 'srcplay-' + k, text: 'Play', disabled: !clips.length, onclick: function () {
              playToSource({ file: pick.value }, k, pick.value).then(load);
            } }),
            h('button', { class: 'btn small', id: 'srcstop-' + k, text: 'Stop', disabled: x.idle, onclick: function () {
              act('POST', '/api/sources', { source: k, action: 'stop' }, function () { say('Source ' + k + ' stopped.'); load(); });
            } })));
        }
        if (chain) chainRows(k, x).forEach(function (el) { row.appendChild(el); });
        body.appendChild(row);
      });
      if (d.warning) body.appendChild(h('div', { class: 'hint warn', id: 'srcwarn', role: 'status', text: 'A source plays a clip of more than 720 lines while two others play: ' + d.warning + '.' }));
      body.appendChild(h('div', { class: 'hint', text: 'A surface shows the source chosen under Shows. Sources 2 and up have no sound and take a clip (or a shader, on the New renderer) at a cut; the crossfade is Source 1\'s.' }));
    }
    load();
    return card;
  }
  function live() {
    var bank = S.banks[S.bank];
    var pads = h('div', { class: 'pads', id: 'pads' });
    if (canOp() && !S.sourcesAsked) { S.sourcesAsked = true; sourcesSeen(null); }
    (bank ? bank.pads : []).forEach(function (p, i) { pads.appendChild(padButton(S.bank, i, p)); });
    // Play > Pads (D65, D72): the pads with their banks, the big Vibes button above them as it was on Live, how one
    // clip gives way to the next (transitionCard(), which was on Shape > Picture), and the snapshot. What Live also
    // held is elsewhere: the transport is the strip at the foot of every screen (transport()); the strips of the
    // playing shader and of the effect were copies of what the Shaders screen and the Effect screen hold, and are gone.
    return h('div', { class: 'screen', id: 'padsscreen' },
      guestNote('pads'),
      h('div', { class: 'livecols', id: 'livecols' },
      window.mctlShaders ? window.mctlShaders.liveRow(shaderCtx()) : null,
      h('div', { class: 'banks' }, S.banks.map(function (b, i) {
        return h('button', { class: 'btn' + (i === S.bank ? ' on' : ''), text: b.name.replace('Bank ', 'Bank '), 'aria-pressed': i === S.bank ? 'true' : 'false',
          onclick: function () { S.bank = i; redrawPart('pads'); } });
      })),
      playToRow(),
      pads,
      canOp() ? h('button', { class: 'btn small', text: S.editing ? 'Done editing' : 'Edit pads', onclick: function () { S.editing = !S.editing; redrawPart('pads'); } }) : null,
      transitionCard(),
      previewBlock()));
  }
  // A row of buttons of which one is chosen.
  function choice(opts, current, onpick) {
    return h('div', { class: 'row' }, opts.map(function (o) {
      return h('button', { class: 'btn grow' + (o.value === current ? ' on' : ''), text: o.label, disabled: !can('live') || o.disabled,
        onclick: function () { onpick(o.value); } });
    }));
  }
  // How one clip gives way to the next, and how long that takes (D72: on Play > Pads, where the next clip is tapped;
  // it was on Shape > Picture). The names of the transitions are this one list. A choice draws this card again, and
  // nothing else of the page.
  function transitionCard() {
    var m = (S.status && S.status.mix) || {};
    var setMix = function (patch) {
      var next = { transition: m.transition, duration: m.duration };
      Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
      // drawn again once the node's new status is in: a fixed 150 ms drew the old choice when the status was slower,
      // and the card then showed the old transition as chosen until the page was opened again
      act('POST', '/api/mix', next, function () {
        var redraw = function () { if (card.isConnected) card.parentNode.replaceChild(transitionCard(), card); };
        poll().then(redraw, redraw);
      });
    };
    var card = h('div', { class: 'card', id: 'transitioncard' },
      h('div', { class: 'k', text: 'Transition between clips' }),
      choice([{ label: 'Cut', value: 'cut' }, { label: 'Dip to black', value: 'dip' }, { label: 'Crossfade', value: 'crossfade' }],
        m.transition, function (v) { setMix({ transition: v }); }),
      // two to a row: four of these names do not fit a phone's width (the width sweep, D64)
      [[['Wipe from left', 'wipe-from-left'], ['Wipe from right', 'wipe-from-right']], [['Wipe from top', 'wipe-from-top'], ['Wipe from bottom', 'wipe-from-bottom']],
        [['Slide off left', 'slide-left'], ['Slide off right', 'slide-right']], [['Slide off up', 'slide-up'], ['Slide off down', 'slide-down']]].map(function (pair) {
        return choice(pair.map(function (o) { return { label: o[0], value: o[1] }; }), m.transition, function (v) { setMix({ transition: v }); });
      }),
      // The box gave up on this transition and dips to black instead (mix.fallback, D71): why, in the box's own
      // words, and Try again, which does what choosing the transition again does. setMix replaces this card alone
      // (a render() here would wipe the desk).
      m.fallback ? h('div', { class: 'mixfallback', id: 'mixfallback', role: 'status' },
        h('div', { class: 'hint warn', id: 'mixfallbackwhy', text: 'This node is not doing that transition now: ' + m.fallback + '.' }),
        can('live') ? h('button', { class: 'btn small', id: 'mixretry', text: 'Try again', onclick: function () { setMix({}); } }) : null) : null,
      // classic mpv (every Pi 3) cuts into a shader whatever is chosen here (D73); the New renderer takes the transition
      m.shader_cut ? h('div', { class: 'hint', id: 'mixshadercut', text: m.shader_cut }) : null,
      h('div', { class: 'k', text: 'Duration' }),
      choice([0.5, 1, 2, 5].map(function (d) { return { label: d + 's', value: d }; }), m.duration, function (v) { setMix({ duration: v }); }));
    return card;
  }
  // The box's word on the transition (mix.fallback, D71) changes without anybody pressing anything: it gives up
  // after slow stills and tries again after five minutes. The card under the pads follows the poll, drawn again
  // alone as setMix draws it (the old panel showed a change only on the next visit to the Mix screen).
  function followFallback(m) {
    var card = document.getElementById('transitioncard');
    if (!card) return;
    var shown = card.querySelector('#mixfallbackwhy');
    var want = m.fallback ? 'This node is not doing that transition now: ' + m.fallback + '.' : '';
    var cut = card.querySelector('#mixshadercut');           // the note about a node that cuts into a shader follows the poll too
    if ((shown ? shown.textContent : '') === want && (cut ? cut.textContent : '') === (m.shader_cut || '')) return;
    card.parentNode.replaceChild(transitionCard(), card);
  }
  // The one transport strip (D65, chosen in D63; D72): what is playing, the place in it, Speed and Loop,
  // and Previous, back 10 s, forward 10 s, Next, Fade (one button, D75), Pause (Play while paused), Stop and Blackout, at the foot of every
  // screen at every width. These are the controls Live had in its Now playing card and in its bottom row, and (D72)
  // the Speed slider and the Loop button that were on Shape > Controls, with the ids they had; there is no second
  // copy on any screen. Under 600 px the strip shows Previous, Next, Stop and Blackout, and More opens the rest in
  // place. It is built once and kept across redraws (so a finger on a slider is not cut off by a card that draws
  // itself again), and built anew only when the device or its role changes: what it shows is written into it by
  // patchLive() with every answer of the box.
  var dock = null;
  function transport() {
    // A guest while guest controls are open (D80) has Previous, Next, Stop and Blackout here, the four the box takes
    // from him, sent as his own forms (guestSend); every other control of the strip stays disabled for him, so
    // nothing he can press is refused. Locked, or a device that only watches: all disabled, as before.
    var canLive = can('live'), guest = canGuest(), GUEST_STRIP = { prev: 1, next: 1, stop: 1, black: 1 };
    var key = (S.device ? S.device.role : '') + '|' + canLive + '|' + guest;
    if (dock && dock.key === key) return dock.el;
    var b = function (id, text, label, cls, fn) { return h('button', { class: 'btn tpb ' + cls, id: id, text: text, 'aria-label': label || false, disabled: !canLive && !(guest && GUEST_STRIP[id]), onclick: fn }); };
    var ctl = function (action, value) {
      return function (e) {
        if (guest) return guestSend('/api/control', { action: action }, '', e.currentTarget);
        act('POST', '/api/control', value === undefined ? { action: action } : { action: action, value: value }, poll);
      };
    };
    var more = h('button', { class: 'btn tpmore', id: 'wsmore', 'aria-expanded': 'false', 'aria-controls': 'wstp', text: 'More', onclick: function () {
      var open = !el.classList.contains('open');
      el.classList.toggle('open', open);
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      more.textContent = open ? 'Less' : 'More';
      moreBelow();
    } });
    var el = h('div', { class: 'tp', id: 'wstp', role: 'group', 'aria-label': 'Transport' },
      // (fold f-...: what leaves the one line of a wider panel for More, in the stylesheet's order: back and forward
      // 10 s first, then Fade, Speed, Loop, Previous and Next; never Pause, Stop, Blackout (keep), which a
      // phone's closed strip shows too, with More beside them. The place in the clip is never behind More: where it
      // has no room on the line it is a slim bar along the strip's top edge, the same one control, placed there by
      // the stylesheet.)
      h('div', { class: 'tpinfo' }, h('div', { id: 'np', style: false, text: '' }), h('div', { class: 'tpmeta' }, h('div', { class: 'k', id: 'plpos' }), h('div', { class: 'k', id: 'time' })), more),
      h('div', { class: 'tpscrub' }, seekBar(canLive)),
      h('div', { class: 'tpgrp' }, speedBar(canLive),
        h('button', { class: 'btn tpb tpx tploop fold f-loop', text: 'Loop: off', disabled: !canLive, onclick: function () {
          act('POST', '/api/control', { action: 'loop', value: !looping() }, poll);
        } })),
      h('div', { class: 'tpgrp' },
        b('prev', 'Prev', 'Previous clip', 'tpx fold f-steps', ctl('prev')),
        b('back10', '- 10 s', 'Back 10 seconds', 'tpx fold f-ten', ctl('seek', -10)),
        b('fwd10', '+ 10 s', 'Forward 10 seconds', 'tpx fold f-ten', ctl('seek', 10)),
        b('next', 'Next', 'Next clip', 'tpx fold f-steps', ctl('next'))),
      h('div', { class: 'tpgrp' },
        // the one fade button (D75): out, then in, decided by the box; fadeShow() in patchLive() keeps its words and its flash
        fadeButton('btn tpb tpx fold f-fades', canLive),
        // play and pause in one button (the owner, 2026-11-11: "Make the freeze and stop buttons into play/pause and stop
        // buttons"): Pause while a clip plays, Play while it is paused. The id stays #freeze for the controllers and the tests
        b('freeze', 'Pause', null, 'keep', ctl('pause'))),
      h('div', { class: 'tpgrp' },
        b('stop', 'Stop', null, 'keep', ctl('stop')),
        b('black', 'Blackout', null, 'keep', function () {
          var on = !(S.status && S.status.mix && S.status.mix.blackout);
          if (guest) return guestSend('/api/blackout', { on: on }, '', null);
          act('POST', '/api/blackout', { on: on }, poll);
        })));
    el.addEventListener('scroll', moreBelow);
    keepScroll(el, { when: function () { return el.classList.contains('open'); } });      // (More open: a panel over the page)
    dock = { key: key, el: el };
    return el;
  }
  // ---- screen snapshot ----------------------------------------------------
  // One picture of what the box is showing, on request. Not a live view: on a Pi 4 each snapshot stalls playback
  // for about a quarter of a second (measured: a continuous preview dropped 4.7 frames a second, one every five
  // seconds still dropped 1.3), so nothing here repeats by itself.
  function previewBlock() {
    var img = h('img', { id: 'preview', alt: 'What the screen was showing', hidden: true });
    var note = h('div', { class: 'hint', id: 'previewmsg', hidden: true });
    var btn = h('button', { class: 'btn small', id: 'previewbtn', text: 'Take snapshot' });
    function tell(text) { img.hidden = true; note.hidden = false; note.textContent = text; btn.disabled = false; }
    img.addEventListener('load', function () { note.hidden = true; img.hidden = false; btn.disabled = false; });
    img.addEventListener('error', function () { tell('No picture: the player gave something that is not a picture. Try again in a moment.'); });
    // Asked with fetch, so the answer's status can be read: an idle player is not an error. The picture is then
    // shown from a data: address (the page's policy allows no blob: pictures).
    btn.addEventListener('click', function () {
      btn.disabled = true; note.hidden = false; note.textContent = 'Taking a snapshot...';
      fetch('/api/preview.jpg?t=' + Date.now(), { credentials: 'same-origin' }).then(function (r) {
        // 409 is "no picture, and that is not a fault": an idle player, or an NDI source that has sent too few pictures
        // for the player to copy one (the box says which, in words).
        if (r.status === 409) return r.json().then(function (d) {
          tell(d && typeof d.error === 'string' && d.error.indexOf('NDI') >= 0 ? d.error.charAt(0).toUpperCase() + d.error.slice(1) + '.' : 'Nothing is on the screen right now.');
        }, function () { tell('Nothing is on the screen right now.'); });
        if (!r.ok) return tell('No picture: the player is not running or could not make one. Try again in a moment.');
        return r.blob().then(function (blob) {
          var reader = new FileReader();
          reader.onload = function () { img.src = reader.result; };
          reader.onerror = function () { tell('No picture: it could not be read. Try again.'); };
          reader.readAsDataURL(blob);
        });
      }, function () { tell('No picture: no connection to the node.'); });
    });
    return h('div', { class: 'card', id: 'previewcard' },
      h('div', { class: 'row between' }, h('div', { class: 'k', text: 'Screen' }), btn),
      h('div', { class: 'hint', text: 'A snapshot briefly stalls playback, so it only happens when you tap.' }),
      img, note);
  }
  // Position: a slider that follows the clip, and jumps where it is released. While a finger is on it, the
  // once-a-second status update must not move it.
  var seeking = false;
  function seekBar(canLive) {
    var bar = h('input', { type: 'range', id: 'seek', class: 'seek', min: 0, max: 1000, step: 1, value: 0, 'aria-label': 'Position in the clip', disabled: !canLive });
    bar.addEventListener('pointerdown', function () { seeking = true; });
    bar.addEventListener('input', function () {
      seeking = true;
      var pl = (S.status && S.status.player) || {};
      if (pl.duration > 0) document.getElementById('time').textContent = clock(pl.duration * bar.value / 1000) + ' / ' + clock(pl.duration);
    });
    bar.addEventListener('change', function () {
      var pl = (S.status && S.status.player) || {};
      if (pl.duration > 0) act('POST', '/api/control', { action: 'seek_to', value: Math.round(pl.duration * bar.value / 10) / 100 }, function () { seeking = false; poll(); });
      else seeking = false;
    });
    bar.addEventListener('pointerup', function () { setTimeout(function () { seeking = false; }, 1500); });
    return bar;
  }
  // In a low window the open strip is held to half the window and scrolls inside (the stylesheet): while a part of
  // it is below what is shown, the strip says so, and its lower edge fades.
  function moreBelow() {
    if (dock) dock.el.classList.toggle('below', dock.el.scrollHeight - dock.el.scrollTop - dock.el.clientHeight > 4);
  }
  // Speed: the slider that was on Shape > Controls, with its id. Like the place in the clip, it is not moved by the
  // once-a-second status update while a finger is on it.
  var speeding = false;
  function speedBar(canLive) {
    var out = h('span', { class: 'k', id: 'mvout', text: '1.00x' });
    var bar = h('input', { id: 'mv', type: 'range', min: 25, max: 200, step: 5, value: 100, disabled: !canLive });
    var send = function (v) { act('POST', '/api/control', { action: 'speed', value: v / 100 }); };
    var sendSoon = throttle(send, 80);
    bar.addEventListener('pointerdown', function () { speeding = true; });
    bar.addEventListener('input', function () { speeding = true; out.textContent = (bar.value / 100).toFixed(2) + 'x'; sendSoon(+bar.value); });
    bar.addEventListener('change', function () { send(+bar.value); setTimeout(function () { speeding = false; }, 1500); });
    return h('div', { class: 'tpspeed tpx fold f-speed' }, h('label', { for: 'mv' }, 'Speed', out), bar);
  }
  function looping() {
    var pl = (S.status && S.status.player) || {};
    return !!(pl.loop_file && pl.loop_file !== 'no' || pl.loop_playlist && pl.loop_playlist !== 'no');
  }
  // Shaders and Vibes lives in shaders.js; it borrows these helpers.
  function shaderCtx() {
    return { h: h, api: api, act: act, can: ctxCan, owner: function () { return can('full'); }, guestOpen: canGuest, guestSend: guestSend, say: say, poll: poll, moduleOn: moduleOn, state: S, confirmRow: confirmRow,
      rowShown: function (id) { return sysRows().some(function (r) { return r.id === id && rowShown(r); }); },
      // a feature's one switch, used where its controls are shown on another page (MIDI and DMX on the Shaders page)
      switchFeature: !can('full') ? function () { return Promise.resolve({ ok: false, data: { error: 'Switching a feature on or off is the owner\'s.' } }); } : function (id, on) {
        var row = sysRows().filter(function (r) { return r.id === id; })[0];
        S.sysFresh = false;
        return runSwitch([moduleStep(row.module)].concat(row.steps || []), on, row.offInner, null);
      },
      // An answer of the box said this module is off while its page still shows it as on (switched off on another
      // device, or the answer overtook this page's own switch): the modules are read again and the page follows.
      moduleSaidOff: function () {
        api('GET', '/api/modules').then(function (r) {
          if (!r.ok) return;
          S.modules = r.data.modules;
          if (pageId() && pageSwitch.steps && pageOn(pageSwitch.steps) !== pageSwitch.on) redrawSystem();
        });
      },
      openShaders: function () { openSys('vibes', S.tab); } };
  }
  function patchLive() {
    var st = S.status || {}, pl = st.player || {}, sys = st.system || {};
    var np = document.getElementById('np');
    if (!np) return;
    np.textContent = pl.running && pl.path ? (pl.stream || base(pl.path)) : (pl.running ? 'Player idle' : 'Player not running');
    var seekEl = document.getElementById('seek');
    var frac = pl.duration > 0 && pl.position >= 0 ? Math.min(1, pl.position / pl.duration) : 0;
    if (seekEl && !seeking) {
      seekEl.value = Math.round(frac * 1000); seekEl.disabled = !can('live') || !(pl.duration > 0); fillRanges();
      // a screen reader hears the place as time, not as a number of thousandths (the review of #112)
      seekEl.setAttribute('aria-valuetext', pl.duration > 0 ? clock(pl.position) + ' of ' + clock(pl.duration) : 'Nothing to seek in');
    }
    var timeEl = document.getElementById('time');
    if (timeEl && !seeking) timeEl.textContent = clock(pl.position) + ' / ' + clock(pl.duration);
    var speed = document.getElementById('mv');
    if (speed && !speeding) {
      // A live source (NDI, the capture input, a stream) plays at 1.00x whatever the Mix speed is: the bar then shows
      // the speed that is kept for the next clip, and says so in its label (D62; the hold is the box's).
      var held = !!pl.speed_held;
      var pct = String(Math.round(((held ? pl.speed_level : pl.speed) || 1) * 100));
      if (speed.value !== pct) { speed.value = pct; fillRanges(); }
      document.getElementById('mvout').textContent = (held ? '1.00x \u00b7 live' : (speed.value / 100).toFixed(2) + 'x');     // short: the label has 150 px on a laptop
      speed.parentNode.classList.toggle('held', held);
      speed.title = held ? 'A live source is playing (NDI, the capture input or a stream): it plays at 1.00x. This speed is kept for the next clip.' : '';
    }
    var loop = dock && dock.el.querySelector('.tploop');
    if (loop) loop.textContent = 'Loop: ' + (looping() ? 'on' : 'off');
    var plpos = document.getElementById('plpos');
    if (plpos) plpos.textContent = pl.playlist_count > 1 && pl.playlist_pos >= 0 ? 'Clip ' + (pl.playlist_pos + 1) + ' of ' + pl.playlist_count : '';
    ['prev', 'next'].forEach(function (id) { var el = document.getElementById(id); if (el) el.disabled = !(can('live') || canGuest()) || !(pl.playlist_count > 1); });
    var tp = document.getElementById('testpattern');
    if (tp) { tp.textContent = pl.test_pattern ? 'Test pattern off' : 'Test pattern'; tp.classList.toggle('on', !!pl.test_pattern); }
    if (pl.test_pattern) np.textContent = 'Test pattern (colour bars)';
    if (pl.test_tone) np.textContent = 'Test tone (' + pl.test_tone + ')';
    if (pl.capture) np.textContent = 'Live input' + (pl.capture.device ? ' (' + pl.capture.device + ', ' + pl.capture.mode + ')' : '');
    if (pl.ndi) np.textContent = 'NDI' + (typeof pl.ndi === 'string' ? ': ' + pl.ndi : ' input');
    if (window.mctlShaders) window.mctlShaders.patch(shaderCtx(), pl, np);
    // D74: the effect is named over a shader too (it stays on there), so no guard on pl.shader here.
    // An effect left on through Stop (D165) is not named while nothing is loaded: the line says the player is idle.
    if (pl.effect && window.mctlEffects && pl.running && pl.loaded !== false) np.textContent += ' \u00b7 effect: ' + window.mctlEffects.nice(pl.effect);
    np.title = np.textContent;          // the line is cut with dots where it is long: the whole of it is here
    nowLive(np.textContent, pl, st.mix || {});
    nowPresence(st.presence);
    var temp = typeof sys.temp_c === 'number' ? Math.round(sys.temp_c) + '°C' : '';
    var pill = document.getElementById('pill');
    // the node's own name (the owner, 2026-11-07: "show the node's name"), without the nxlx- every node's name starts with
    var nodeName = String(sys.name || '').replace(/^nxlx-/i, '');
    if (pill) pill.textContent = [nodeName || sys.board, temp, pl.running ? 'OK' : 'No player'].filter(Boolean).join(' · ');
    // Play and Pause: what the node says is on the screen (a clip, a shader, Vibes, a capture, NDI, the test pattern, a
    // tone), not the path, which it hides for most of those; with nothing on it and nothing to play again, there is nothing
    // to press (review of PR 280)
    var f = document.getElementById('freeze');
    if (f) {
      var loaded = pl.loaded === undefined ? !!pl.path : pl.loaded === true;
      f.textContent = pl.paused || !loaded ? 'Play' : 'Pause';
      if (canOp()) f.disabled = !loaded && pl.replay === false;
    }
    fadeShow(document.getElementById('fade'), st.mix);
    var b = document.getElementById('black'); if (b) { var on = st.mix && st.mix.blackout; b.classList.toggle('flash', !!on); b.textContent = on ? 'Show' : 'Blackout'; }      // flashing for as long as it is on, as the fade button is (D75)
    var pads = document.getElementById('pads');
    if (pads && S.banks[S.bank]) {
      S.banks[S.bank].pads.forEach(function (p, i) {
        var el = pads.children[i];
        if (!el) return;
        var playing = padPlaying(p, pl);
        el.classList.toggle('on', !!playing);
        el.setAttribute('aria-pressed', playing ? 'true' : 'false');
      });
      padRefusal(pads, pl);
      followFallback(st.mix || {});
    }
  }
  function openSheet(bank, index) { S.sheet = { bank: bank, index: index }; app.appendChild(heldSheet()); }
  function heldSheet() { var el = sheet(); return keepScroll(el, { box: el.querySelector('.sheet') }); }      // (a dialog: the page behind it never scrolls)
  var ENDINGS = [['loop', 'Loop'], ['stop', 'Play once, then black'], ['hold', 'Play once, hold the last frame']];
  // The pad editor's choice between a clip and a shader (D73), put into the sheet that `sheet` has built: two
  // buttons under the heading, and a second list beside the clips'. The clip's own parts (the ending and the list)
  // are found by what they are and hidden while the shaders show. A shader with presets asks which one next.
  function padKinds(el, s, close) {
    var box = el.querySelector('.sheet'), clips = [box.querySelector('label[for="padending"]'), box.querySelector('#padending'), box.querySelector('.list')];
    var current = (S.banks[s.bank] && S.banks[s.bank].pads[s.index]) || {};
    var list = h('div', { class: 'list', id: 'padshaders' });
    var save = function (id, preset) {
      var body = { bank: s.bank, index: s.index, label: padShaderNice(id).slice(0, 40), shader: id };
      if (preset) body.preset = preset;
      act('POST', '/api/pads', body, function (d) { padsGot(d); close(); });
    };
    var row = function (text, title, go, on) { return h('button', { class: 'btn padpick' + (on ? ' on' : ''), title: title, onclick: go }, h('span', { class: 't', text: text })); };
    var presets = function (sh) {
      list.textContent = '';
      list.appendChild(h('div', { class: 'k', id: 'padpresethead', text: padShaderNice(sh.id) + ': start with' }));
      list.appendChild(row('Its own start', 'The preset called default if there is one, else the values of the file', function () { save(sh.id, ''); }, padShader(current) === sh.id && !current.preset));
      sh.presets.forEach(function (name) { list.appendChild(row(name, name, function () { save(sh.id, name); }, padShader(current) === sh.id && current.preset === name)); });
    };
    var fill = function () {
      list.textContent = '';
      if (!moduleOn('shaders')) { list.appendChild(h('div', { class: 'k', id: 'padshadersoff', text: 'Shaders are off. Turn on the Shaders and Vibes module in Setup, then give the pad a shader.' })); return; }
      list.appendChild(h('div', { class: 'k', text: 'Loading the shaders...' }));
      api('GET', '/api/shaders').then(function (r) {
        if (!list.isConnected) return;
        list.textContent = '';
        var all = r.ok && r.data.shaders ? r.data.shaders.filter(function (x) { return !x.error; }) : [];
        if (!all.length) { list.appendChild(h('div', { class: 'k', text: r.ok ? 'No shaders on the node yet.' : (r.data.error || 'The shaders could not be read.') })); return; }
        all.forEach(function (sh) {
          list.appendChild(row(padShaderNice(sh.id), padShaderNice(sh.id), function () { if (sh.presets && sh.presets.length) presets(sh); else save(sh.id, ''); }, padShader(current) === sh.id));
        });
      });
    };
    // The third kind (D62): an NDI source, chosen from the sources that are allowed already and the ones on the
    // network now, each with where it comes from. Nothing is typed: the pad takes an id from this list.
    var ndiList = h('div', { class: 'list', id: 'padndi' });
    var saveNdi = function (src) {
      act('POST', '/api/pads', { bank: s.bank, index: s.index, label: String(src.name).slice(0, 40), ndi: src.id }, function (d) { padsGot(d); close(); });
    };
    var fillNdi = function () {
      ndiList.textContent = '';
      if (!moduleOn('inputs-ndi')) { ndiList.appendChild(h('div', { class: 'k', id: 'padndioff', text: 'NDI is off. Turn on NDI input in Setup, then give the pad a source.' })); return; }
      ndiList.appendChild(h('div', { class: 'k', text: 'Looking for sources...' }));
      api('GET', '/api/ndi').then(function (r) {
        if (!ndiList.isConnected) return;
        ndiList.textContent = '';
        if (!r.ok) { ndiList.appendChild(h('div', { class: 'k', id: 'padndierr', text: ndiSentence(r.data.error || 'the NDI sources could not be read') })); return; }
        var d = r.data, seen = {}, rows = [];
        (d.sources || []).forEach(function (x) { seen[x.id] = true; rows.push({ id: x.id, name: x.name, from: x.from, here: true, twins: !!x.twins }); });
        (d.allowed || []).forEach(function (x) { if (!seen[x.id]) rows.push({ id: x.id, name: x.name, from: x.from, here: false }); });
        if (!rows.length) {
          ndiList.appendChild(h('div', { class: 'k', id: 'padndiempty', text: d.setup === false ? 'NDI is not set up on this node yet. Setup, NDI input says how.'
            : !d.helper || !d.runtime.loaded ? 'NDI cannot look for sources on this node yet. Setup, NDI input says why.'
              : 'No NDI sources found yet. Switch on NDI output in the sending program, on the same network as the node. Setup, NDI input lists what the node finds.' }));
          return;
        }
        rows.forEach(function (x) {
          var given = (d.addresses || []).indexOf(padNdiHost(x.from)) >= 0;
          var sub = x.from + ' \u00b7 ' + (given ? 'an address the owner gave' : 'found by its announcement') + ' \u00b7 ' +
            (x.twins ? 'two senders use this name here: not for a pad' : x.here ? 'on the network now' : 'not on the network now');
          ndiList.appendChild(h('button', { class: 'btn padpick padndirow' + (padNdi(current) === x.id ? ' on' : ''), 'data-ndi': x.id, title: x.name + ', ' + sub, disabled: !!x.twins,
            onclick: function () { saveNdi(x); } }, h('span', { class: 't', text: x.name }), h('span', { class: 't s', text: sub })));
        });
        ndiList.appendChild(h('div', { class: 'hint', id: 'padndinote', text: NDI_PAD_NOTE }));
      });
    };
    // The fourth kind (D94): a render cue, to a node the owner listed: an OSC address with typed arguments (a
    // profile's cue fills them in), and whether to show the node's NDI picture after it.
    var renderList = h('div', { class: 'list', id: 'padrender' });
    var had = padRender(current);
    var cueState = { node: had ? had.node : '', address: had ? had.address : '', show: had ? !!had.show : false,
      args: had ? (had.args || []).map(function (a) { return { type: a.type, value: String(a.value) }; }) : [] };
    var fillRender = function () {
      renderList.textContent = '';
      renderList.appendChild(h('div', { class: 'k', text: 'Loading the render nodes...' }));
      api('GET', '/api/render').then(function (r) {
        if (!renderList.isConnected) return;
        renderList.textContent = '';
        if (!r.ok || !r.data.nodes.length) { renderList.appendChild(h('div', { class: 'k', id: 'padrenderempty', text: r.ok ? 'No render nodes yet. The owner adds them under Setup, Render nodes.' : (r.data.error || 'The render nodes could not be read.') })); return; }
        var d = r.data;
        if (!d.nodes.some(function (n) { return n.id === cueState.node; })) cueState.node = d.nodes[0].id;
        var node = d.nodes.filter(function (n) { return n.id === cueState.node; })[0];
        var pick = h('select', { class: 'text-input', id: 'padrendernode', 'aria-label': 'Render node' },
          d.nodes.map(function (n) { return h('option', { value: n.id, text: n.name, selected: n.id === cueState.node }); }));
        pick.addEventListener('change', function () { cueState.node = pick.value; fillRender(); });
        var addr = h('input', { class: 'text-input mono', id: 'padrenderaddress', placeholder: '/nxlx/scene', value: cueState.address, maxlength: 128 });
        addr.addEventListener('input', function () { cueState.address = addr.value; });
        var showPic = h('input', { type: 'checkbox', id: 'padrendershow', checked: cueState.show && !!node.ndi, disabled: !node.ndi });
        showPic.addEventListener('change', function () { cueState.show = showPic.checked; });
        var err = h('div', { class: 'msg inmsg', id: 'padrendererr', role: 'alert' });
        var template = profilePick(d.profiles, node.profile, function (a, args) { cueState.address = a; cueState.args = args; fillRender(); }, 'padrender');
        renderList.appendChild(h('div', { class: 'addform' }, labelled('Node', pick), template ? labelled('Cue', template) : null,
          labelled('OSC address', addr, 'Leave it empty to only show the node\'s picture.'), argRows(cueState.args, d.max_args, 'padrender'),
          h('label', { class: 'row', for: 'padrendershow' }, showPic, h('span', { text: node.ndi ? ' Then show ' + node.name + '\'s NDI picture' : ' No NDI picture is chosen for ' + node.name })),
          h('button', { class: 'btn on pri', id: 'padrendersave', text: 'Save the cue', onclick: function () {
            var args = argsOut(cueState.args);
            if (typeof args === 'string') return sayAt(err, args, true);
            var cue = { node: cueState.node, show: !!(cueState.show && node.ndi) };
            if (cueState.address.trim()) { cue.address = cueState.address.trim(); cue.args = args; }
            var label = (node.name + (cue.address ? ' ' + cue.address.split('/').pop() : '')).slice(0, 40);
            api('POST', '/api/pads', { bank: s.bank, index: s.index, label: label, render: cue }).then(function (r2) {
              if (!r2.ok) return sayAt(err, r2.data.error || 'The cue could not be saved.', true);
              padsGot(r2.data); close();
            });
          } }), err, h('div', { class: 'hint', text: d.sent_words + '.' })));
      });
    };
    var kinds = ['clip', 'shader', 'ndi', 'render'];
    var show = function (kind) {
      s.kind = kind;        // kept on the open sheet: a redraw of the page while it is open must not flip it back
      clips.forEach(function (c) { if (c) c.hidden = kind !== 'clip'; });
      list.hidden = kind !== 'shader';
      ndiList.hidden = kind !== 'ndi';
      renderList.hidden = kind !== 'render';
      if (kind === 'render') fillRender();
      kinds.forEach(function (k, i) {
        seg.children[i].classList.toggle('on', kind === k);
        seg.children[i].setAttribute('aria-pressed', kind === k ? 'true' : 'false');
      });
      if (kind === 'shader') fill();
      if (kind === 'ndi') fillNdi();
    };
    var seg = h('div', { class: 'seg', id: 'padkind', role: 'group', 'aria-label': 'What this pad plays' },
      h('button', { class: 'btn segbtn', id: 'padkindclip', text: 'Clip', onclick: function () { show('clip'); } }),
      h('button', { class: 'btn segbtn', id: 'padkindshader', text: 'Shader', onclick: function () { show('shader'); } }),
      h('button', { class: 'btn segbtn', id: 'padkindndi', text: 'NDI source', onclick: function () { show('ndi'); } }),
      h('button', { class: 'btn segbtn', id: 'padkindrender', text: 'Render cue', onclick: function () { show('render'); } }));
    var head = box.querySelector('h2');
    box.insertBefore(seg, head.nextSibling);
    box.insertBefore(list, clips[2] ? clips[2].nextSibling : null);
    box.insertBefore(ndiList, list.nextSibling);
    box.insertBefore(renderList, ndiList.nextSibling);
    show(s.kind || (padRender(current) ? 'render' : padNdi(current) ? 'ndi' : padShader(current) ? 'shader' : 'clip'));
    return el;
  }
  function sheet() {
    var s = S.sheet;
    var close = function () { S.sheet = null; if (el.parentNode) el.parentNode.removeChild(el); redrawPart('pads'); };
    var current = (S.banks[s.bank] && S.banks[s.bank].pads[s.index]) || {};
    var ending = h('select', { class: 'text-input', id: 'padending', 'aria-label': 'When the clip ends' },
      ENDINGS.map(function (e) { return h('option', { value: e[0], text: e[1], selected: e[0] === (current.ending || 'loop') }); }));
    var pick = function (file) {
      var label = file ? file.replace(/\.[^.]+$/, '').slice(0, 40) : '';
      act('POST', '/api/pads', { bank: s.bank, index: s.index, label: label, file: file, ending: ending.value }, function (d) { padsGot(d); close(); });
    };
    var el = padKinds(h('div', { class: 'picker', onclick: function (e) { if (e.target.className === 'picker') close(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Choose a clip for this pad' },
        h('h2', { text: 'Pad ' + (s.index + 1) }),
        h('label', { class: 'k', for: 'padending', text: 'When the clip ends' }), ending,
        h('div', { class: 'list' }, S.media.length ? S.media.map(function (f) {
          return h('button', { class: 'btn', text: f, onclick: function () { pick(f); } });
        }) : h('div', { class: 'k', text: 'No clips in the media folder yet.' })),
        h('button', { class: 'btn', text: 'Clear pad', onclick: function () { pick(''); } }),
        h('button', { class: 'btn', text: 'Cancel', onclick: close }))), s, close);
    return el;
  }

  // ---- mix ------------------------------------------------------------
  function slider(id, label, min, max, step, value, fmt, send) {
    var out = h('span', { class: 'k', text: fmt(value) });
    var input = h('input', { id: id, type: 'range', min: min, max: max, step: step, value: value, disabled: !can('live') });
    var sendSoon = throttle(send, 80);
    input.addEventListener('input', function () { out.textContent = fmt(+input.value); sendSoon(+input.value); });
    input.addEventListener('change', function () { send(+input.value); });
    return h('div', { class: 'card slider' }, h('label', { for: id }, label, out), input);
  }
  // Shape (D65, D72): what the Mix tab held. Effect (the Effects card) and Picture are two columns of the area's one
  // build, with Sound (soundCards(), under the Sound page's card); the mapping card is on Shape > Mapping, its one
  // place. Speed and Loop are on the transport strip (transport()), the Transition on Play > Pads
  // (transitionCard()), and Test pattern on Shape > Mapping (testPattern()).
  function effectPart() {
    return h('div', { class: 'screen', id: 'effectscreen' }, strobeShown() ? strobeCard() : null,
      window.mctlEffects ? window.mctlEffects.mixCard(shaderCtx()) : null);
  }
  // ---- the Strobe (D134): a button that flashes for as long as it is held, and its settings ------------------------
  // The owner, 2026-11-11: "a hold-to-strobe button for the panel... that stops the moment you let go", with rate and
  // colour. A hold is a lease on the node (POST /api/strobe/hold, renewed every 0.2 s, ended at once by a release and
  // within about half a second by silence), under a holder made for this tab alone. It starts on the press and ends on
  // anything that could mean the finger is gone: lifting it, sliding off, the browser taking the touch, the window losing
  // focus, the page being hidden or left. A renewal that is refused ends it too: the person lets go and presses again.
  // On Shape > Effect, at the top: where the effects are, and a place one goes to on purpose (the strip is pressed in
  // passing). Operators and Owners, not over remote support (the node lets a helper release only).
  var STROBE_HOLDER = (function () {
    var b = new Uint8Array(12);
    try { crypto.getRandomValues(b); } catch (e) { for (var i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); }
    return 'panel-' + Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  })();
  var strobeHeld = null;           // {timer, button, say} while this tab holds the strobe
  function strobeShown() { return canOp() && !(S.device && S.device.remote) && moduleOn('shaders'); }
  function strobeLetGo(why) {
    var x = strobeHeld;
    if (!x) return;
    strobeHeld = null;
    clearInterval(x.timer);
    x.button.classList.remove('on', 'flash');
    x.button.setAttribute('aria-pressed', 'false');
    strobeRelease();
    x.say(why || 'Ready. Hold the button to flash.');
  }
  // The release goes with keepalive, so that it is still sent when the page is being left (pagehide); its answer is
  // always 200 and nothing waits for it (review of PR 282)
  function strobeRelease() {
    try {
      fetch('/api/strobe/release', { method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify({ holder: STROBE_HOLDER }) }).catch(function () {});
    } catch (e) { /* the page is going: the lease runs out by itself within half a second */ }
  }
  ['blur', 'pagehide'].forEach(function (ev) { window.addEventListener(ev, function () { strobeLetGo(); }); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') strobeLetGo(); });
  function strobeLine(t) { t = sentence(t); return /[.!?]$/.test(t) ? t : t + '.'; }      // (the node's words may end with a full stop already)
  var STROBE_WAYS = [['colour', 'To the colour'], ['black', 'To black'], ['add', 'Colour added']];
  var strobeOldPoll = null;              // the timer of the card before, ended only when a new card starts its own
  function readyLine(d) {
    if (d.warn) return 'Nothing to flash over: play a clip, a stream, a live input or a shader first.';
    return d.path === 'effect' ? 'Ready. Hold the button to flash. (This node puts it on as the effect: the first flash takes a moment.)' : 'Ready. Hold the button to flash.';
  }
  function strobeCard() {
    var state = h('div', { class: 'hint', id: 'strobestate', role: 'status', text: 'Getting ready...' });
    var say = function (t) { state.textContent = t; };
    var hold = h('button', { class: 'btn strobehold', id: 'strobehold', type: 'button', 'aria-pressed': 'false', disabled: true, text: 'Hold to strobe' });
    var sets = h('div', { class: 'list sp', id: 'strobesets' });
    var card = h('div', { class: 'card', id: 'strobecard' }, h('div', { class: 'k sent', id: 'strobehead', text: 'Strobe: flashes for as long as you hold it' }), hold, state, sets);
    var renewEvery = 200;
    var shown = '', warnRun = 0;      // the last ready or warning line this card said, and how many readings in a row carried a warning
    function show(r) {          // what a hold or a renewal said
      if (!strobeHeld) return;
      var d = r.data || {};
      strobeHeld.button.classList.toggle('flash', d.on === true);
      say(d.waiting ? 'Waiting a moment: flashes are kept a third of a second apart.' : d.on ? 'Flashing. Let go to stop.' : 'Held.');
    }
    function press() {
      if (strobeHeld || hold.disabled) return;
      strobeHeld = { timer: null, button: hold, say: say };
      hold.classList.add('on');
      hold.setAttribute('aria-pressed', 'true');
      say('Starting...');
      api('POST', '/api/strobe/hold', { holder: STROBE_HOLDER }).then(function (r) {
        // let go before the answer: the release went before the hold arrived, so a hold that was taken is released again
        if (!strobeHeld || strobeHeld.button !== hold) { if (r.ok) strobeRelease(); return; }
        if (!r.ok) { strobeLetGo(strobeLine(r.data.error || 'the strobe did not start')); return; }
        show(r);
        strobeHeld.timer = setInterval(function () {
          if (!hold.isConnected) { strobeLetGo(); return; }
          api('POST', '/api/strobe/renew', { holder: STROBE_HOLDER }).then(function (n) {
            if (!strobeHeld || strobeHeld.button !== hold) return;
            if (!n.ok) { strobeLetGo('It stopped (' + (n.data.error || 'the node did not renew it') + '). Let go and press again.'); return; }
            show(n);
          });
        }, renewEvery);
      });
    }
    hold.addEventListener('pointerdown', function (e) { if (e.button !== undefined && e.button > 0) return; e.preventDefault(); press(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { hold.addEventListener(ev, function () { strobeLetGo(); }); });
    hold.addEventListener('keydown', function (e) { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(); } });
    hold.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); strobeLetGo(); } });
    hold.addEventListener('blur', function () { strobeLetGo(); });
    hold.addEventListener('contextmenu', function (e) { e.preventDefault(); });      // (a long press on a phone is a hold here, not a menu)
    function put(body, after) {
      api('POST', '/api/strobe', body).then(function (r) {
        if (!r.ok) { say(strobeLine(r.data.error || 'that was not taken')); return; }
        if (after) after(r.data);
      });
    }
    function draw(d) {
      sets.textContent = '';
      var st = d.settings || {}, lim = d.limits || {}, rl = lim.rate || {}, fl = lim.flash || {};
      var top = Math.min(typeof rl.max === 'number' ? rl.max : 3, typeof rl.cap === 'number' && !lim.faster ? rl.cap : 99);
      var rate = h('input', { type: 'range', id: 'stroberate', min: rl.min || 0.5, max: top, step: rl.step || 0.05, value: st.rate });
      var rateOut = h('span', { class: 'k', id: 'stroberateval', text: String(+(+st.rate).toFixed(2)) + ' a second' });
      rate.addEventListener('input', function () { rateOut.textContent = String(+(+rate.value).toFixed(2)) + ' a second'; });
      rate.addEventListener('change', function () { put({ rate: +rate.value }); });      // (on letting go of the slider: a rate change while flashing waits 0.35 s)
      var flash = h('input', { type: 'range', id: 'strobeflash', min: fl.min || 10, max: fl.max || 250, step: 5, value: st.flash });
      var flashOut = h('span', { class: 'k', id: 'strobeflashval', text: st.flash + ' ms' });
      flash.addEventListener('input', function () { flashOut.textContent = flash.value + ' ms'; });
      flash.addEventListener('change', function () { put({ flash: +flash.value }); });
      var colour = h('input', { type: 'color', class: 'swatchpick', id: 'strobecolour', value: /^#[0-9a-f]{6}$/i.test(st.colour || '') ? st.colour : '#ffffff', 'aria-label': 'Colour of the flash' });
      colour.addEventListener('change', function () { put({ colour: colour.value }); });
      var ways = h('div', { class: 'seg', role: 'group', id: 'strobeway', 'aria-label': 'Flash to' }, STROBE_WAYS.filter(function (w) {
        return !Array.isArray(lim.ways) || lim.ways.indexOf(w[0]) >= 0;
      }).map(function (w) {
        return h('button', { class: 'btn segbtn' + (st.way === w[0] ? ' on' : ''), id: 'strobeway-' + w[0], 'aria-pressed': st.way === w[0] ? 'true' : 'false', text: w[1], onclick: function () {
          put({ way: w[0] }, function (n) { draw(n); });
        } });
      }));
      sets.appendChild(h('div', { class: 'ctl' }, h('div', { class: 'ctlhead' }, h('label', { for: 'stroberate', text: 'Flashes a second' }), rateOut), rate,
        h('div', { class: 'hint', text: lim.faster ? 'Up to ' + top + ' a second: faster than the flash limit is allowed on this node.' : 'Up to ' + top + ' a second, the limit for people sensitive to flashing light.' })));
      sets.appendChild(h('div', { class: 'ctl' }, h('div', { class: 'ctlhead' }, h('label', { for: 'strobecolour', text: 'Colour' })), colour));
      sets.appendChild(h('div', { class: 'ctl' }, h('div', { class: 'ctlhead' }, h('label', { for: 'strobeflash', text: 'How long each flash lasts' }), flashOut), flash));
      sets.appendChild(h('div', { class: 'ctl' }, h('div', { class: 'k', text: 'Flash to' }), ways));
    }
    api('GET', '/api/strobe').then(function (r) {
      if (!card.isConnected && !document.getElementById('strobecard')) return;
      if (!r.ok) { say(strobeLine(r.data.error || 'the strobe could not be read')); return; }
      var d = r.data || {};
      if (d.hold && typeof d.hold.renew_every === 'number' && d.hold.renew_every > 0) renewEvery = Math.max(100, Math.min(250, d.hold.renew_every * 1000));
      draw(d);
      if (!d.available) { say(strobeLine(d.why || 'the strobe is not available')); return; }
      hold.disabled = false;
      if (document.getElementById('strobecard') !== card) return;      // an answer for a card already replaced: its timer must not end the new card's
      shown = readyLine(d);
      warnRun = d.warn ? 2 : 0;                           // the first draw says it at once
      say(shown);
      api('POST', '/api/strobe', { arm: true });          // so the first hold is quick (D134: the loaded copy)
      // The node says "warn" when nothing plays for the strobe to flash over; that changes without the card being drawn
      // again, so the status line is read again every 3 seconds: this card's own timer, ended when it is gone, idle while
      // held or while the page is hidden. It changes the line only while the line still shows what the card last said (a
      // refusal or an error stays), and the warning needs two readings in a row (a loop point or a clip start has no
      // picture for a moment).
      clearInterval(strobeOldPoll);
      var timer = setInterval(function () {
        if (!card.isConnected) { clearInterval(timer); return; }
        if (strobeHeld || document.visibilityState === 'hidden') return;
        api('GET', '/api/strobe').then(function (r2) {
          if (strobeHeld || !card.isConnected || !r2.ok || !r2.data || !r2.data.available) return;
          warnRun = r2.data.warn ? warnRun + 1 : 0;
          if (r2.data.warn && warnRun < 2) return;
          if (state.textContent !== shown && state.textContent !== 'Ready. Hold the button to flash.') return;      // (letting go says the plain line)
          shown = readyLine(r2.data);
          say(shown);
        });
      }, 3000);
      strobeOldPoll = timer;
    });
    return card;
  }
  function picturePart() {
    var m = (S.status && S.status.mix) || {};
    var ctl = function (action) { return function (value) { act('POST', '/api/control', { action: action, value: value }); }; };
    var again = function () { poll(); setTimeout(function () { redrawPartIfShown('picture'); }, 200); };
    return h('div', { class: 'screen', id: 'picturescreen' },
      h('div', { class: 'grid2' },
        slider('mo', 'Opacity', 0, 100, 1, m.opacity === undefined ? 100 : m.opacity, function (v) { return v + '%'; }, ctl('opacity')),
        slider('ms', 'Size', 1, 200, 1, m.size === undefined ? 100 : m.size, function (v) { return v + '%'; }, ctl('size')),
        slider('mp', 'Position X', -100, 100, 1, m.position === undefined ? 0 : m.position, function (v) { return String(v); }, ctl('position')),
        slider('mpy', 'Position Y', -100, 100, 1, m.position_y === undefined ? 0 : m.position_y, function (v) { return String(v); }, ctl('position_y'))),
      h('div', { class: 'card' },
        h('div', { class: 'k sent', text: 'Mirror (for rear projection or a mirror rig; costs the node some work)' }),
        h('div', { class: 'row' },
          h('button', { class: 'btn grow' + (m.flip_h ? ' on' : ''), id: 'fliph', text: 'Flip left-right', 'aria-pressed': m.flip_h ? 'true' : 'false', disabled: !can('live'),
            onclick: function () { act('POST', '/api/control', { action: 'flip_h', value: !m.flip_h }, again); } }),
          h('button', { class: 'btn grow' + (m.flip_v ? ' on' : ''), id: 'flipv', text: 'Flip upside down', 'aria-pressed': m.flip_v ? 'true' : 'false', disabled: !can('live'),
            onclick: function () { act('POST', '/api/control', { action: 'flip_v', value: !m.flip_v }, again); } }))),
      overlayCard(),
      h('div', { class: 'card' },
        h('div', { class: 'k', text: 'Rotate' }),
        choice([0, 90, 180, 270].map(function (d) { return { label: d + '°', value: d }; }), m.rotate === undefined ? 0 : m.rotate,
          function (v) { ctl('rotate')(v); setTimeout(function () { poll(); redrawPartIfShown('picture'); }, 200); })),
      h('div', { class: 'row' },
        // (Test pattern is on Shape > Mapping; a device that has no Mapping screen, its module being off, keeps it here)
        hasScreen('shape/mapping') ? null : testPattern(),
        h('button', { class: 'btn grow', text: 'Reset mix', disabled: !can('live'),
          onclick: function () { act('POST', '/api/control', { action: 'reset' }, again); } })));
  }
  // Test pattern: colour bars in place of what plays, to line a projector up by (D72: on Shape > Mapping; it was on
  // Shape > Picture, and before the shell on Live).
  function testPattern() {
    return h('button', { class: 'btn small grow', id: 'testpattern', text: 'Test pattern', disabled: !can('live'), onclick: function () {
      var on = !(S.status && S.status.player && S.status.player.test_pattern);
      act('POST', '/api/testpattern', { on: on }, poll);
    } });
  }
  // Shape > Sound: Volume and Audio, which were on Mix, above the Sound page's own card (where the sound comes out,
  // the test tone). A guest, who has no Sound page, gets the two as they had them on Mix.
  function soundCards() {
    var pl = (S.status && S.status.player) || {};
    return [
      slider('mvol', 'Volume', 0, 130, 1, Math.round(pl.volume === undefined || pl.volume === null ? 100 : pl.volume), function (v) { return v + '%'; },
        function (v) { act('POST', '/api/control', { action: 'volume', value: v }); }),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', text: 'Audio: ' + (pl.muted ? 'mute' : 'on'), disabled: !can('live'),
          onclick: function () { act('POST', '/api/control', { action: 'mute', value: !pl.muted }, function () { poll(); setTimeout(function () { redrawPartIfShown('sound'); }, 200); }); } }))];
  }

  // Pictures over the video (D100): a list of PNGs from the media folder (logo, watermark, masks), each with its own
  // switch and place in the order; the box combines the ones that are on into one picture at the screen's size (a
  // later one over an earlier one) and draws it over the video, in screen space (over a mapping too). The whole
  // overlay has its own switch. The combining runs on the box in the background: the line under the title says
  // "Combining..." until the picture is on the screen, and asks again until then.
  function overlayCard() {
    var body = h('div', { class: 'list', id: 'overlaybody' }, h('div', { class: 'k', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'overlaycard' }, h('div', { class: 'k sent', text: 'Overlay pictures (logos or masks over the video)' }), body);
    var timer = null;
    function send(change, control) {
      if (control) control.disabled = true;
      return act('POST', '/api/overlay', change, function (data) { say(''); draw(data); }).then(function (r) { if (!r.ok) load(); return r; });
    }
    function statusText(d) {
      var st = d.status || {}, n = st.count || 0;
      if (st.state === 'combining') return 'Combining...';
      if (st.state === 'error') return st.message || 'The masks could not be combined';
      if (!d.on) return d.masks.length ? 'The overlay is off' : 'No masks yet';
      var line = st.state === 'on' && n ? (n === 1 ? '1 mask on' : n + ' masks on') : 'Nothing is shown';
      return st.message ? line + ': ' + st.message : line;
    }
    function draw(d) {
      clearTimeout(timer);
      if (asking(card)) { timer = setTimeout(load, 1000); return; }    // a question is open in the card: keep it
      body.textContent = '';
      var live = can('live'), st = d.status || {};
      body.appendChild(h('div', { class: 'hint', id: 'overlaystatus', role: 'status', text: statusText(d) }));
      if (d.masks.length || d.choices.length) {         // with no mask yet it shows the picture chosen under Add, as before D100
        body.appendChild(h('button', { class: 'btn' + (d.on ? ' on' : ''), id: 'overlaytoggle', 'aria-pressed': d.on ? 'true' : 'false', disabled: !live,
          text: d.on ? 'Overlay is on. Turn off' : 'Show overlay',
          onclick: function (e) {
            var pick = document.getElementById('overlayfile');
            var change = d.masks.length || !pick ? { on: !d.on } : { add: pick.value, on: true };
            e.target.textContent = d.on ? 'Turning off...' : 'Combining...';
            send(change, e.target);
          } }));
      }
      var list = h('div', { class: 'list', id: 'overlaylist' });
      d.masks.forEach(function (m, i) {
        var sw = h('button', { class: 'switch maskswitch', role: 'switch', 'aria-checked': m.on ? 'true' : 'false', 'aria-label': 'Mask ' + m.file, disabled: !live,
          onclick: function () { send({ mask: m.file, mask_on: !m.on }, sw); } });
        var remove = h('button', { class: 'btn small maskremove', text: 'Remove', 'aria-label': 'Remove ' + m.file, disabled: !live, onclick: function () {
          confirmRow('Take ' + m.file + ' out of the masks? The picture stays in the Library.', 'Remove', 'Keep', function () { send({ remove: m.file }); }, remove);
        } });
        list.appendChild(h('div', { class: 'item maskrow' },
          h('span', { text: (i + 1) + '. ' + m.file + (m.missing ? ' (not in the Library)' : '') }),
          h('div', { class: 'row' },
            h('span', { class: 'switchlabel', text: m.on ? 'On' : 'Off' }), sw,
            h('button', { class: 'btn small maskup', text: 'Up', 'aria-label': 'Move ' + m.file + ' up', disabled: !live || i === 0,
              onclick: function (e) { send({ mask: m.file, move: 'up' }, e.target); } }),
            h('button', { class: 'btn small maskdown', text: 'Down', 'aria-label': 'Move ' + m.file + ' down', disabled: !live || i === d.masks.length - 1,
              onclick: function (e) { send({ mask: m.file, move: 'down' }, e.target); } }),
            remove)));
      });
      body.appendChild(list);
      var free = d.choices.filter(function (n) { return !d.masks.some(function (m) { return m.file === n; }); });
      if (!d.choices.length) {
        body.appendChild(h('div', { class: 'k', id: 'overlaynone', text: 'Upload a PNG (transparent where the video should show) in the Library (under Play) to use it here.' }));
      } else if (d.masks.length >= d.max) {
        body.appendChild(h('div', { class: 'hint', id: 'overlayfull', text: 'Up to ' + d.max + ' masks. Remove one to add another.' }));
      } else if (free.length) {
        var sel = h('select', { class: 'text-input grow', id: 'overlayfile', 'aria-label': 'Picture to add', disabled: !live },
          free.map(function (n) { return h('option', { value: n, text: n }); }));
        body.appendChild(h('div', { class: 'row' }, sel,
          h('button', { class: 'btn', id: 'overlayadd', text: d.masks.length ? 'Add' : 'Add and show', disabled: !live, onclick: function (e) {
            var change = { add: sel.value };
            if (!d.masks.length) change.on = true;          // the first picture: show it, as the one picture of before did
            send(change, e.target);
          } })));
      }
      if (d.masks.length > 1) body.appendChild(h('div', { class: 'hint', text: 'Later masks are drawn over earlier ones. They stay in place on the screen, over a mapping too.' }));
      if (st.state === 'combining') timer = setTimeout(load, 700);
    }
    // Asked again only while this card is on the page (a redraw of the page makes a new one, which asks for itself).
    function load(first) {
      clearTimeout(timer);
      if (!first && document.getElementById('overlaycard') !== card) return;
      api('GET', '/api/overlay').then(function (r) {
        if (document.getElementById('overlaycard') !== card) return;
        if (r.ok) draw(r.data); else { body.textContent = ''; body.appendChild(h('div', { class: 'k', text: r.data.error || 'Not available' })); }
      });
    }
    load(true);
    return card;
  }

  // ---- Graphics (D129, slice 2): text and logos the node draws on the screen --------------------------------------
  // Play > Graphics (a page of Setup that is also a screen of Play, as Mapping is a screen of Shape). Two cards: the
  // graphics themselves (up to 8, each a text or a logo, each with its own Show / Hide and Replay, and a big Hide all at
  // the top) and the logo files (upload, thumbnails, rename, delete). The node makes a small picture of each graphic with
  // nxlx-raster; the New renderer's GPU draws it and moves it (fade, typewriter, scroll, crawl), and on classic mpv the
  // fade and the typewriter are stepped about twelve times a second and scroll and crawl are not offered (the node says
  // which it is: `mode` and `note`). Keys, effects and "over or as a source" are said to come later, in words, and not
  // offered. A typed line is previewed by the node (the preview is a picture the node makes, so it is what the wall gets)
  // without being saved or shown until Send.
  // It is an Operator's and an Owner's: the box refuses a Guest every route, and the screen is not offered to one.
  var GFX_COLOURS = [['#ffffff', 'White'], ['#ffd400', 'Yellow'], ['#ff4fa3', 'Pink'], ['#39e08c', 'Green'], ['#4fb3ff', 'Blue'], ['#ff5a36', 'Orange'], ['#000000', 'Black']];
  var GFX_ANCHORS = [['tl', 'Top left'], ['tc', 'Top centre'], ['tr', 'Top right'], ['ml', 'Middle left'], ['mc', 'Centre'], ['mr', 'Middle right'], ['bl', 'Bottom left'], ['bc', 'Bottom centre'], ['br', 'Bottom right']];
  var GFX_MOTIONS = [['none', 'None'], ['fade', 'Fade'], ['typewriter', 'Typewriter'], ['scroll', 'Scroll'], ['crawl', 'Crawl']];
  var GFX_MOTION_HINTS = {
    none: 'It appears and goes at once.',
    fade: 'It fades in when it is shown and out when it is hidden. A new line fades in again.',
    typewriter: 'It is typed out, line after line, when it is shown and for each new line.',
    scroll: 'It rises from the bottom of the screen to the top, like credits, and is gone.',
    crawl: 'It runs from the right edge to the left, like a ticker, as one line. A line too long for this node\'s ticker at this size is refused with the reason.'
  };
  var gfxOpen = {};               // which graphics have their settings open: kept when the cards are drawn again
  var gfxTimers = {};             // a preview waiting for the typing to stop, by graphic
  var gfxSeq = 0, gfxNext = 0;
  var gfxPostSeq = 0, gfxPostApplied = 0, gfxPostsOpen = 0;     // the answers of POSTs apply in the order they were sent; a GET sent before a POST, or while one is out, never overwrites it
  var gfxLast = {};               // the picture last asked for, by graphic: what it was made from, and its address (a redraw shows it again without asking)
  function gfxStatusWords(it) {
    var s = it.status || {};
    if (s.state === 'error') return s.message || 'This could not be drawn.';
    if (s.state === 'building') return 'Drawing...';
    if (s.state === 'held') return s.message || 'Held back while a code is on the screen.';
    if (s.state !== 'on') return 'Off';
    return 'On the screen' + (s.missing ? '. ' + plural(s.missing, 'character') + ' cannot be drawn.' : '') + (s.message ? '. ' + s.message : '');
  }
  function gfxSeconds(v) { return (Math.round(v * 10) / 10).toFixed(1) + ' s'; }
  function graphicsCards() {
    var d = null, timer = null, live = can('live');
    var body = h('div', { class: 'list', id: 'graphicsbody' }, h('div', { class: 'k', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'graphicscard' }, h('div', { class: 'k sent', text: 'Text and logos on the screen' }), body);
    var filesBody = h('div', { class: 'list', id: 'logofiles' });
    var filesNote = h('div', { class: 'msg inmsg', id: 'logoresult', role: 'status' });
    var filesCard = h('div', { class: 'card', id: 'logofilescard' }, h('div', { class: 'k sent', text: 'Logo files' }), filesBody, filesNote);
    var uploading = false;

    function post(change, opts) {          // opts.quiet: a slider is in a hand, so the cards are not drawn again; opts.preview: a graphic whose picture changed
      opts = opts || {};
      var mine = ++gfxPostSeq;
      gfxPostsOpen++;
      return act('POST', '/api/graphics', change, function (data) {
        say('');
        if (mine < gfxPostApplied) return;          // a later tap has been answered already: this one is older news
        gfxPostApplied = mine;
        d = data;
        if (opts.openNew && data.items.length) gfxOpen[data.items[data.items.length - 1].id] = true;      // a graphic just added opens its settings
        if (opts.quiet) patch(); else draw(true);
        if (opts.preview) previewSoon(opts.preview, 150);
      }).then(function (r) { gfxPostsOpen--; if (!r.ok && !opts.quiet) load(); return r; }, function (e) { gfxPostsOpen--; throw e; });
    }
    // how many are on the screen: the stage is on and the graphic is switched on and did not fail (one that failed says so on its card)
    function shownCount() { return d.on ? d.items.filter(function (i) { return i.on && i.status.state !== 'error'; }).length : 0; }
    function headline() {
      if (!d.available) return 'The picture helper is not running on this node, so text and logos cannot be drawn.';
      if (shownCount()) return plural(shownCount(), 'graphic') + ' on the screen';
      if (!d.on && d.items.some(function (i) { return i.on; })) return 'Hidden with Hide all. Show a graphic to bring them back.';
      return d.items.length ? 'Nothing on the screen' : 'No graphics yet';
    }
    // what changed without a redraw: the headline, each graphic's words, and the buttons that follow them
    function patch() {
      var line = document.getElementById('graphicsstatus');
      if (line) line.textContent = headline();
      var hide = document.getElementById('graphicshideall');
      if (hide) hide.disabled = !live || !shownCount();
      d.items.forEach(function (it) {
        var s = document.getElementById('graphic-' + it.slot + '-state');
        if (s) { s.textContent = gfxStatusWords(it); s.className = 'state' + (it.status.state === 'error' ? ' err' : ''); }
        var b = document.getElementById('graphic-' + it.slot + '-show'), shown = it.on && d.on;
        if (b) { b.textContent = shown ? 'Hide' : 'Show'; b.classList.toggle('on', shown); b.setAttribute('aria-pressed', shown ? 'true' : 'false'); b.setAttribute('aria-label', (shown ? 'Hide ' : 'Show ') + it.name); }
        var rp = document.getElementById('graphic-' + it.slot + '-replay');
        if (rp) rp.disabled = !live || !canReplay(it);
      });
      if (d.items.some(function (i) { return i.status.state === 'building'; })) { clearTimeout(timer); timer = setTimeout(load, 500); }
    }
    // The picture of a graphic as the node will draw it, with the line as typed (not saved): after the typing stops.
    function madeFrom(it, typed) { return JSON.stringify([it.kind, it.place, it.kind === 'text' ? [it.text.font, it.text.weight, it.text.size, it.text.colour, it.text.align, it.text.leading, it.text.outline, it.text.shadow, it.text.plate, typed] : it.logo, d.screen]); }
    function previewSoon(id, wait) {
      clearTimeout(gfxTimers[id]);
      var at = Math.max(Date.now() + (wait === undefined ? 400 : wait), gfxNext);      // one preview in each 250 ms for all the graphics: the node makes five a second at most
      gfxNext = at + 250;
      gfxTimers[id] = setTimeout(function () {
        var it = d && d.items.filter(function (x) { return x.id === id; })[0], img = it && document.getElementById('graphic-' + it.slot + '-preview');
        if (!img) return;
        var field = document.getElementById('graphic-' + it.slot + '-text'), typed = field ? field.value : '';
        if (field ? !typed.trim() : (!it.logo.file || it.logo.missing)) { img.classList.add('none'); delete gfxLast[id]; return; }      // nothing to draw yet
        // the typed line goes in the body of a POST, never in the address (the node's access log keeps addresses)
        var mine = { made: madeFrom(it, typed), url: '' }, ask = { id: id };
        if (field) ask.text = typed;
        gfxLast[id] = mine;
        fetch('/api/graphics/preview.png', { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' }, body: JSON.stringify(ask) }).then(function (r) {
          if (!r.ok) throw new Error('no picture');
          return r.blob();
        }).then(function (blob) {
          if (gfxLast[id] !== mine) return;          // a newer ask overtook this one
          var rd = new FileReader();                 // a data: address (the page's img-src allows self and data:, not blob:)
          rd.onload = function () { if (gfxLast[id] === mine) { mine.url = rd.result; img.src = mine.url; } };
          rd.onerror = function () { if (gfxLast[id] === mine) img.classList.add('none'); };
          rd.readAsDataURL(blob);
        }, function () { if (gfxLast[id] === mine) img.classList.add('none'); });
      }, Math.max(0, at - Date.now()));
    }
    function sw(label, on, set, id) { return toggle(id, label, on, set); }

    // A scroll rises from below the screen to above it, so where it sits across the screen is what the grid's column and the
    // nudge across say; its height is its journey. A crawl runs across the screen, so only the grid's row and the nudge
    // down say anything. Said under the grid, and the nudge that does nothing is greyed out.
    function movesAcross(it) { return it.motion.kind === 'crawl' && (d.motions || []).indexOf('crawl') >= 0; }
    function movesUp(it) { return it.motion.kind === 'scroll' && (d.motions || []).indexOf('scroll') >= 0; }
    function anchorHint(it, id) {
      if (movesAcross(it)) return h('div', { class: 'hint', id: id + '-anchorhint', text: 'A crawl runs right across the screen, so only the row counts here: top, middle or bottom, and Nudge down. Left, centre and right matter again with another motion.' });
      if (movesUp(it)) return h('div', { class: 'hint', id: id + '-anchorhint', text: 'A scroll rises from below the screen to above it, so only the column counts here: left, centre or right, and Nudge across. Top, middle and bottom matter again with another motion.' });
      return null;
    }
    function anchorGrid(it, id) {
      var grid = h('div', { class: 'anchorgrid', role: 'group', 'aria-label': 'Where ' + it.name + ' sits' });
      GFX_ANCHORS.forEach(function (a) {
        grid.appendChild(h('button', { class: 'btn' + (it.place.anchor === a[0] ? ' on' : ''), id: id + '-anchor-' + a[0], 'aria-label': a[1], 'aria-pressed': it.place.anchor === a[0] ? 'true' : 'false',
          title: a[1], disabled: !live, onclick: function () { post({ id: it.id, set: { place: { anchor: a[0] } } }, { preview: it.id }); } }, h('span', { class: 'dot', 'aria-hidden': 'true' })));
      });
      return grid;
    }
    function placeSliders(it, id) {
      var put = function (key) { return function (v) { var p = {}; p[key] = v; post({ id: it.id, set: { place: p } }, { quiet: true, preview: it.id }); }; };
      var nx = slider(id + '-x', 'Nudge across', -100, 100, 1, it.place.x, function (v) { return v + '%'; }, put('x'));
      var ny = slider(id + '-y', 'Nudge down', -100, 100, 1, it.place.y, function (v) { return v + '%'; }, put('y'));
      if (movesAcross(it)) nx.querySelector('input').disabled = true;       // a crawl crosses the whole screen: across means nothing
      if (movesUp(it)) ny.querySelector('input').disabled = true;           // a scroll goes from the bottom to the top: down means nothing
      return [nx, ny, slider(id + '-opacity', 'Opacity', 0, 100, 1, it.place.opacity, function (v) { return v + '%'; }, put('opacity'))];
    }
    function colourRow(it, id, value, label, send) {
      var row = h('div', { class: 'swatches', role: 'group', 'aria-label': label });
      GFX_COLOURS.forEach(function (c) {
        var b = h('button', { class: 'gfxswatch' + (value.toLowerCase() === c[0] ? ' on' : ''), id: id + '-' + c[0].slice(1), 'aria-label': c[1], 'aria-pressed': value.toLowerCase() === c[0] ? 'true' : 'false', title: c[1], disabled: !live,
          onclick: function () { send(c[0]); } });
        b.style.background = c[0];
        row.appendChild(b);
      });
      var pick = h('input', { type: 'color', class: 'swatchpick', id: id + '-custom', value: value, 'aria-label': label + ': another colour', disabled: !live });
      pick.addEventListener('change', function () { send(pick.value); });
      row.appendChild(pick);
      return row;
    }
    function textForm(it, id) {
      var t = it.text, font = d.fonts.filter(function (f) { return f.id === t.font; })[0] || d.fonts[0];
      var put = function (patch) { post({ id: it.id, set: { text: patch } }, { preview: it.id }); };
      var putQuiet = function (key) { return function (v) { var p = {}; p[key] = v; post({ id: it.id, set: { text: p } }, { quiet: true, preview: it.id }); }; };
      var fontSel = h('select', { class: 'text-input', id: id + '-font', 'aria-label': 'Font', disabled: !live }, d.fonts.map(function (f) { return h('option', { value: f.id, text: f.name, selected: f.id === t.font }); }));
      fontSel.addEventListener('change', function () { put({ font: fontSel.value }); });
      var out = [labelled('Font', fontSel, font.note)];
      if (font.min !== font.max) out.push(slider(id + '-weight', 'Weight', font.min, font.max, 10, t.weight, function (v) { return String(v); }, putQuiet('weight')));
      out.push(slider(id + '-size', 'Size (share of the screen\'s height)', 1, 60, 0.5, t.size, function (v) { return v + '%'; }, putQuiet('size')));
      out.push(h('div', { class: 'k', text: 'Colour' }), colourRow(it, id + '-colour', t.colour, 'Text colour', function (c) { put({ colour: c }); }));
      out.push(h('div', { class: 'seg', role: 'group', 'aria-label': 'Alignment' }, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']].map(function (a) {
        return h('button', { class: 'btn segbtn' + (t.align === a[0] ? ' on' : ''), id: id + '-align-' + a[0], 'aria-pressed': t.align === a[0] ? 'true' : 'false', text: a[1], disabled: !live, onclick: function () { put({ align: a[0] }); } });
      })));
      out.push(sw('Outline', t.outline.on, function (v) { put({ outline: { on: v } }); }, id + '-outline'));
      if (t.outline.on) out.push(colourRow(it, id + '-outlinecolour', t.outline.colour, 'Outline colour', function (c) { put({ outline: { colour: c } }); }),
        slider(id + '-outlinewidth', 'Outline width', 1, 20, 0.5, t.outline.width, function (v) { return v + '%'; }, function (v) { post({ id: it.id, set: { text: { outline: { width: v } } } }, { quiet: true, preview: it.id }); }));
      out.push(sw('Shadow', t.shadow.on, function (v) { put({ shadow: { on: v } }); }, id + '-shadow'));
      if (t.shadow.on) out.push(slider(id + '-shadowsoft', 'Shadow softness', 0, 100, 1, t.shadow.soft, function (v) { return v + '%'; }, function (v) { post({ id: it.id, set: { text: { shadow: { soft: v } } } }, { quiet: true, preview: it.id }); }));
      out.push(sw('Back plate', t.plate.on, function (v) { put({ plate: { on: v } }); }, id + '-plate'));
      if (t.plate.on) out.push(colourRow(it, id + '-platecolour', t.plate.colour, 'Plate colour', function (c) { put({ plate: { colour: c } }); }),
        slider(id + '-plateopacity', 'Plate opacity', 0, 100, 1, t.plate.opacity, function (v) { return v + '%'; }, function (v) { post({ id: it.id, set: { text: { plate: { opacity: v } } } }, { quiet: true, preview: it.id }); }));
      return out;
    }
    // Replay plays the motion again: for a graphic that is on, whose motion this node draws
    function canReplay(it) { return it.on && d.on && it.status.state === 'on' && it.motion.kind !== 'none' && (d.motions || []).indexOf(it.motion.kind) >= 0; }
    // The motion of a graphic. The kinds this node cannot draw are greyed out with the reason (classic mpv draws no scroll
    // and no crawl); a motion chosen earlier that this node cannot draw is said to be drawn still.
    function motionForm(it, id) {
      var m = it.motion, allowed = d.motions || ['none'];
      var put = function (patch) { post({ id: it.id, set: { motion: patch } }); };
      var putQuiet = function (key) { return function (v) { var p = {}; p[key] = v; post({ id: it.id, set: { motion: p } }, { quiet: true }); }; };
      var kinds = h('div', { class: 'seg', role: 'group', 'aria-label': 'Motion', id: id + '-motion' }, GFX_MOTIONS.map(function (k) {
        var ok = allowed.indexOf(k[0]) >= 0;
        return h('button', { class: 'btn segbtn' + (m.kind === k[0] ? ' on' : ''), id: id + '-motion-' + k[0], 'aria-pressed': m.kind === k[0] ? 'true' : 'false', text: k[1],
          disabled: !live || !ok, title: ok ? '' : 'Needs the New renderer.', onclick: function () { put({ kind: k[0] }); } });
      }));
      var out = [h('div', { class: 'k', text: 'Motion' }), kinds];
      if (d.mode !== 'gpu' && d.note) out.push(h('div', { class: 'hint', id: id + '-motionnote', text: d.note }));
      if (allowed.indexOf(m.kind) < 0) out.push(h('div', { class: 'hint', id: id + '-motionstill', text: 'This node cannot draw ' + m.kind + '. It is shown still. Choose one of the motions above.' }));
      else out.push(h('div', { class: 'hint', id: id + '-motionhint', text: GFX_MOTION_HINTS[m.kind] }));
      if (m.kind === 'fade') out.push(slider(id + '-fadein', 'Fade in', 0.1, 30, 0.1, m.seconds, gfxSeconds, putQuiet('seconds')),
        slider(id + '-fadeout', 'Fade out', 0, 30, 0.1, m.out, gfxSeconds, putQuiet('out')));
      if (m.kind === 'typewriter') out.push(slider(id + '-typetime', 'Time to type it all', 0.1, 30, 0.1, m.seconds, gfxSeconds, putQuiet('seconds')));
      if (m.kind === 'scroll' || m.kind === 'crawl') out.push(
        slider(id + '-speed', 'Speed', 2, 100, 1, m.speed, function (v) { return v + '% of the screen a second'; }, putQuiet('speed')),
        sw('Loop', m.loop, function (v) { put({ loop: v }); }, id + '-loop'));
      return [h('div', { class: 'gfxmotion', id: id + '-motionbox' }, out)];
    }
    function linesForm(it, id) {
      var lines = it.text.lines, list = h('div', { class: 'list', id: id + '-lines' });
      lines.forEach(function (l, i) {
        var remove = h('button', { class: 'btn small', id: id + '-line-' + i + '-remove', text: 'Remove', 'aria-label': 'Remove the line ' + l, disabled: !live, onclick: function () {
          var next = lines.slice(); next.splice(i, 1);
          post({ id: it.id, set: { text: { lines: next } } });
        } });
        list.appendChild(h('div', { class: 'item gfxsaved' },
          h('button', { class: 'btn grow linebtn' + (it.text.line === i ? ' on' : ''), id: id + '-line-' + i, text: l, 'aria-label': 'Send the line ' + l, disabled: !live, onclick: function () { post({ id: it.id, line: i }); } }),
          remove));
      });
      if (!lines.length) list.appendChild(h('div', { class: 'hint', text: 'No saved lines yet. A saved line goes to the screen with one tap.' }));
      var add = h('input', { class: 'text-input grow', id: id + '-newline', maxlength: d.limits.text, 'aria-label': 'A line to save', placeholder: 'A line to keep, e.g. THANK YOU, SASKATOON', autocomplete: 'off', disabled: !live });
      function keep() {
        var v = add.value.trim();
        if (!v) return;
        if (lines.length >= d.limits.saved_lines) return say('Up to ' + d.limits.saved_lines + ' saved lines. Remove one first.', true);
        post({ id: it.id, set: { text: { lines: lines.concat([v]) } } });
      }
      add.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); keep(); } });
      return [h('div', { class: 'k', text: 'Saved lines (' + lines.length + ' of ' + d.limits.saved_lines + ')' }), list,
        h('div', { class: 'row' }, add, h('button', { class: 'btn', id: id + '-addline', text: 'Keep line', disabled: !live, onclick: keep }))];
    }
    function logoForm(it, id) {
      var files = d.files, out = [];
      if (!files.length) {
        out.push(h('div', { class: 'hint', id: id + '-nofiles', text: 'No logo files yet. Upload one in Logo files below.' }));
      } else {
        var sel = h('select', { class: 'text-input', id: id + '-file', 'aria-label': 'Logo file', disabled: !live },
          [h('option', { value: '', text: it.logo.file ? '(none)' : 'Choose a logo', selected: !it.logo.file })].concat(files.map(function (f) { return h('option', { value: f.name, text: f.name, selected: f.name === it.logo.file }); })));
        sel.addEventListener('change', function () { if (sel.value) post({ id: it.id, set: { logo: { file: sel.value } } }, { preview: it.id }); });
        out.push(labelled('Logo file', sel, it.logo.missing ? it.logo.file + ' is not in the graphics store any more.' : ''));
      }
      out.push(slider(id + '-size', 'Size (share of the screen\'s width)', 1, 100, 1, it.logo.size, function (v) { return v + '%'; }, function (v) { post({ id: it.id, set: { logo: { size: v } } }, { quiet: true, preview: it.id }); }));
      out.push(slider(id + '-rotate', 'Rotate', -180, 180, 1, it.place.rotate, function (v) { return v + '°'; }, function (v) { post({ id: it.id, set: { place: { rotate: v } } }, { quiet: true, preview: it.id }); }));
      out.push(sw('Mirror', it.place.mirror, function (v) { post({ id: it.id, set: { place: { mirror: v } } }, { preview: it.id }); }, id + '-mirror'));
      out.push(h('div', { class: 'hint', text: 'It uses the transparency the file already has. Luma and chroma keys and effects come in a later release.' }));
      return out;
    }
    function itemCard(it, i) {
      var id = 'graphic-' + it.slot, shown = it.on && d.on, text = it.kind === 'text';
      var top = h('div', { class: 'lhead' }, h('div', { class: 'lname', text: it.name + ' (slot ' + it.slot + ')' }),
        h('div', { class: 'state' + (it.status.state === 'error' ? ' err' : ''), id: id + '-state', role: 'status', text: gfxStatusWords(it) }));
      var showBtn = h('button', { class: 'btn pri big grow' + (shown ? ' on' : ''), id: id + '-show', 'aria-pressed': shown ? 'true' : 'false', 'aria-label': (shown ? 'Hide ' : 'Show ') + it.name, text: shown ? 'Hide' : 'Show',
        disabled: !live, onclick: function () { post({ id: it.id, on: !shown }); } });
      var up = h('button', { class: 'btn small', id: id + '-up', text: 'Up', 'aria-label': 'Move ' + it.name + ' up', disabled: !live || i === 0, onclick: function () { post({ move: it.id, dir: 'up' }); } });
      var down = h('button', { class: 'btn small', id: id + '-down', text: 'Down', 'aria-label': 'Move ' + it.name + ' down', disabled: !live || i === d.items.length - 1, onclick: function () { post({ move: it.id, dir: 'down' }); } });
      var remove = h('button', { class: 'btn small', id: id + '-remove', text: 'Remove', 'aria-label': 'Remove ' + it.name, disabled: !live, onclick: function (e) {
        confirmRow('Take ' + it.name + ' off the screen and remove it?', 'Remove', 'Keep', function () { post({ id: it.id, remove: true }); }, e.currentTarget);
      } });
      var preview = h('img', { class: 'gfxpreview none', id: id + '-preview', alt: 'How ' + it.name + ' looks on the screen. It is made by the node.', width: 640, height: 360 });
      preview.addEventListener('error', function () { preview.classList.add('none'); });
      preview.addEventListener('load', function () { preview.classList.remove('none'); });
      var frame = h('div', { class: 'gfxframe', id: id + '-frame' }, preview, h('div', { class: 'gfxwait hint', id: id + '-nopreview', text: text ? 'Type a line to see it here.' : 'Choose a logo to see it here.' }));
      if (d.screen) frame.style.setProperty('--shape', String(d.screen.width / Math.max(1, d.screen.height)));
      var replayBtn = h('button', { class: 'btn big', id: id + '-replay', text: 'Replay', 'aria-label': 'Play the motion of ' + it.name + ' again', disabled: !live || !canReplay(it),
        onclick: function () { post({ id: it.id, replay: true }); } });
      var kids = [top, h('div', { class: 'row' }, showBtn, replayBtn)];
      if (text) {
        var line = h('textarea', { class: 'text-input gfxtext', id: id + '-text', rows: 2, maxlength: d.limits.text, 'aria-label': 'Text of ' + it.name, placeholder: 'Type a line, e.g. NEXT UP: DJ MARA', disabled: !live });
        line.value = it.text.value;
        var sendNow = function () { post({ id: it.id, text: line.value, on: true }); };
        line.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); sendNow(); } });
        line.addEventListener('input', function () { previewSoon(it.id); });
        kids.push(h('div', { class: 'row' }, line, h('button', { class: 'btn on pri', id: id + '-send', text: 'Send', 'aria-label': 'Send this line to the screen', disabled: !live, onclick: sendNow })),
          h('div', { class: 'hint', text: 'Enter sends the line to the screen; Shift and Enter starts a new line (up to ' + d.limits.lines + ' lines, ' + d.limits.text + ' letters).' }));
      }
      kids.push(frame);
      var name = h('input', { class: 'text-input', id: id + '-name', value: it.name, maxlength: 40, 'aria-label': 'Name of this graphic', autocomplete: 'off', disabled: !live });
      name.addEventListener('change', function () { if (name.value.trim() && name.value.trim() !== it.name) post({ id: it.id, set: { name: name.value.trim() } }); else name.value = it.name; });
      var set = h('details', { class: 'fold', id: id + '-settings', open: !!gfxOpen[it.id] },
        h('summary', { text: 'Look, place, motion and saved lines' }),
        h('div', { class: 'list gfxsettings' }, [labelled('Name', name)].concat(text ? textForm(it, id) : logoForm(it, id),
          [h('div', { class: 'k', text: 'Where on the screen' }), anchorGrid(it, id), anchorHint(it, id)].filter(Boolean), placeSliders(it, id), motionForm(it, id),
          text ? linesForm(it, id) : [],
          [h('div', { class: 'hint', text: 'Drawn over the screen. ' + 'Keys and effects' + ', and showing it over or as one source, come in later releases.' })])));
      set.addEventListener('toggle', function () { gfxOpen[it.id] = set.open; });
      kids.push(set, h('div', { class: 'row wrap' }, up, down, remove));
      var el = h('div', { class: 'graphicitem', id: id, 'data-id': it.id }, kids);
      var last = gfxLast[it.id];
      if (last && last.made === madeFrom(it, text ? it.text.value : '')) preview.src = last.url;       // nothing it is made from changed: the same picture
      else previewSoon(it.id, 30);
      return el;
    }
    function draw(force) {
      clearTimeout(timer);
      if (!force && inUse(card)) { timer = setTimeout(load, 1000); return; }
      if (asking(card)) { timer = setTimeout(load, 1000); return; }
      keepCursor(body, function () {
        body.textContent = '';
        body.appendChild(h('div', { class: 'row wrap' },
          h('div', { class: 'hint grow', id: 'graphicsstatus', role: 'status', text: headline() }),
          h('button', { class: 'btn big', id: 'graphicshideall', text: 'Hide all', disabled: !live || !shownCount(), onclick: function () { post({ all: false }); } })));
        var full = d.items.length >= d.max_items;
        body.appendChild(h('div', { class: 'row wrap' },
          h('button', { class: 'btn on pri grow', id: 'graphicaddtext', text: 'Add text', disabled: !live || full, onclick: function () { post({ add: 'text' }, { openNew: true }); } }),
          h('button', { class: 'btn on pri grow', id: 'graphicaddlogo', text: 'Add logo', disabled: !live || full, onclick: function () { post({ add: 'logo' }, { openNew: true }); } })));
        if (full) body.appendChild(h('div', { class: 'hint', id: 'graphicsfull', text: 'Up to ' + d.max_items + ' graphics. Remove one to add another.' }));
        d.items.forEach(function (it, i) { body.appendChild(itemCard(it, i)); });
        if (!can('full')) body.appendChild(h('div', { class: 'hint', id: 'graphicsctlstate', text: 'Controllers may push text: ' + (d.controllers_text ? 'on' : 'off') + '. The owner switches it.' }));
        else body.appendChild(toggle('graphicsctl', 'Controllers may push text', !!d.controllers_text, function (v) {
          api('POST', '/api/graphics/remote', { allow: v }).then(function (r) {
            if (!r.ok) { say(r.data.error || 'Could not change that', true); load(); return; }
            say(v ? 'OSC can now put a line of text on the screen.' : 'OSC can no longer put text on the screen.'); load();
          });
        }, 'Off unless you switch it on. With it on, a device that passes the OSC locks can set the text of a graphic (/mctl/graphic/N/text and /send). Showing and hiding a graphic over OSC does not need it.'));
        body.appendChild(h('div', { class: 'hint', id: 'graphicsnote', text: 'Masks (Shape > Picture) are full-screen pictures that never move. Graphics are text and logos you place on the screen. This node shows ' + plural(d.max_on, 'graphic') + ' at a time.' }));
      });
      drawFiles();
      patch();
    }
    // ---- the logo files ----
    function say2(text, isErr) { filesNote.textContent = text || ''; filesNote.className = 'msg inmsg' + (isErr ? ' err' : ''); say(text, isErr); }
    function upload(file) {
      var name = file.name;
      uploading = true;
      say2('Sending ' + name + '...');
      var replace = d && d.files.some(function (f) { return f.name === name.replace(/\.[^.]*$/, '') + '.png'; });
      return fetch('/api/graphics/upload?name=' + encodeURIComponent(name) + (replace ? '&replace=1' : ''), { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/octet-stream', 'X-MCTL-Request': '1' }, body: file }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          uploading = false;
          if (r.ok) say2(name + ' is stored as ' + data.name + ' (' + data.width + ' x ' + data.height + ').');
          else say2(data.error || 'The upload failed.', true);
          load(true);
        });
      }, function () { uploading = false; say2('No connection: the upload did not finish.', true); });
    }
    function drawFiles() {
      filesBody.textContent = '';
      var files = d ? d.files : [];
      var picker = h('input', { type: 'file', id: 'logopick', hidden: true, 'aria-label': 'Choose a logo: PNG, JPEG or SVG', accept: 'image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg' });
      picker.addEventListener('change', function () { var f = picker.files[0]; picker.value = ''; if (f) upload(f); });
      filesBody.appendChild(h('div', { class: 'row' }, picker, h('button', { class: 'btn on pri grow', id: 'logouploadbtn', text: 'Upload a logo', disabled: !live || !(d && d.available), onclick: function () { picker.click(); } })));
      filesBody.appendChild(h('div', { class: 'hint', text: 'A PNG, a JPEG or an SVG (text in an SVG must be turned into outlines first). The node checks it, draws it again as a clean PNG and keeps only that. Up to 10 MB.' }));
      var list = h('div', { class: 'list', id: 'logolist' });
      files.forEach(function (f, i) {
        var used = d.items.filter(function (it) { return it.kind === 'logo' && it.logo.file === f.name; }).length;
        var row = h('div', { class: 'item logorow', id: 'logofile-' + i },
          h('img', { class: 'logothumb', src: '/api/graphics/thumb?name=' + encodeURIComponent(f.name) + '&m=' + f.modified, alt: 'A small picture of ' + f.name, width: 64, height: 64, loading: 'lazy' }),
          h('span', { class: 'grow' }, f.name, h('br'), h('span', { class: 'k', text: f.width + ' x ' + f.height + ', ' + Math.max(1, Math.round(f.size / 1024)) + ' KB' + (used ? ', used by ' + plural(used, 'graphic') : '') })),
          h('span', { class: 'row' },
            h('button', { class: 'btn small', id: 'logofile-' + i + '-rename', text: 'Rename', 'aria-label': 'Rename ' + f.name, disabled: !live, onclick: function (e) {
              var rrow = e.currentTarget.closest('.row');
              var to = h('input', { class: 'text-input', 'aria-label': 'New name for ' + f.name, value: f.name, autocomplete: 'off' });
              function back() { if (box.parentNode) box.parentNode.removeChild(box); rrow.hidden = false; }
              var box = h('div', { class: 'confirm renamebox' }, h('span', { text: 'New name (it ends in .png)' }), to, h('div', { class: 'row' },
                h('button', { class: 'btn on pri grow', text: 'Rename', onclick: function () {
                  var nn = to.value.trim();
                  if (!nn || nn === f.name) return back();
                  if (!/\.png$/i.test(nn)) nn += '.png';
                  act('POST', '/api/graphics/file', { rename: f.name, 'new': nn }, function () { say2('Renamed to ' + nn + '. A graphic that used ' + f.name + ' needs the file chosen again.'); load(true); });
                } }),
                h('button', { class: 'btn grow', text: 'Cancel', onclick: back })));
              rrow.hidden = true;
              rrow.parentNode.insertBefore(box, rrow.nextSibling);
              to.focus();
            } }),
            h('button', { class: 'btn small', id: 'logofile-' + i + '-delete', text: 'Delete', 'aria-label': 'Delete ' + f.name, disabled: !live, onclick: function (e) {
              confirmRow('Delete ' + f.name + '?' + (used ? ' ' + plural(used, 'graphic') + ' uses it and will be taken off the screen.' : ''), 'Delete', 'Keep', function () {
                act('POST', '/api/graphics/file', { 'delete': f.name }, function () { say2(f.name + ' is deleted.'); load(true); });
              }, e.currentTarget);
            } })));
        list.appendChild(row);
      });
      if (!files.length) list.appendChild(h('div', { class: 'k', id: 'lognone', text: 'No logo files yet.' }));
      filesBody.appendChild(list);
      if (d && !d.available) filesBody.appendChild(h('div', { class: 'hint warn', id: 'lognothelper', text: 'The picture helper is not running on this node, so a logo cannot be uploaded or drawn.' }));
    }
    // Asked again only while the card is on the page (a redraw of the page makes new cards, which ask for themselves).
    function load(force, first) {
      clearTimeout(timer);
      if (!first && document.getElementById('graphicscard') !== card) return;
      var sentAt = gfxPostSeq;
      api('GET', '/api/graphics').then(function (r) {
        if (document.getElementById('graphicscard') !== card && !first) return;
        if (!first && (gfxPostSeq !== sentAt || gfxPostsOpen > 0)) return;      // a change was sent since (or is out): its answer is the newer one
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'k', text: r.data.error || 'Not available' })); return; }
        d = r.data;
        if (force === true || !inUse(card)) draw(!!force); else patch();
        if (d.items.some(function (i) { return i.status.state === 'building'; })) { clearTimeout(timer); timer = setTimeout(load, 600); }
      });
    }
    load(true, true);
    return [card, filesCard];
  }

  // ---- projection mapping (the old Mapping tab) ------------------------
  // The screen is drawn small on a canvas; drag a corner, or pick one and nudge it. Edit on screen shows outlines on
  // the display itself. Screen corners are pixels of the display; picture corners are parts of the picture (0 to 1).
  var mapUi = { step: 10, whole: false, name: '' };  // survives redraws
  function mapOutline(s) {
    if (s.type !== 'grid') return s.vertices;
    var c = s.cols, r = s.rows, v = s.vertices, at = function (i, j) { return v[i * (c + 1) + j]; }, out = [], k;
    for (k = 0; k <= c; k++) out.push(at(0, k));
    for (k = 1; k <= r; k++) out.push(at(k, c));
    for (k = c - 1; k >= 0; k--) out.push(at(r, k));
    for (k = r - 1; k > 0; k--) out.push(at(k, 0));
    return out;
  }
  // When a new look's stylesheet has loaded ('mctl-look', from the Look page), the mapping display on the page, if
  // any, draws again in its colours. One listener for the page; each display leaves its paint on its canvas.
  window.addEventListener('mctl-look', function () { var c = document.getElementById('mapcanvas'); if (c && c.repaint) c.repaint(); });
  function mapperCard() {
    var body = h('div', { class: 'mapbody', id: 'mapbody' }, h('div', { class: 'card' }, h('div', { class: 'hint', text: 'Loading...' })));
    var card = h('div', { class: 'mapdesk', id: 'mapcard' }, body);
    var mod = S.modules.filter(function (m) { return m.id === 'mapper'; })[0];
    if (!mod || !mod.enabled) {
      body.textContent = '';
      body.appendChild(h('div', { class: 'card' }, h('div', { class: 'k', text: 'Projection mapping (beta)' }), h('div', { class: 'hint', id: 'mapmsg', text: 'Off. Switch it on under Setup, Projection mapping (beta).' })));
      return card;
    }
    if (canOp()) card.appendChild(sourcesCard());        // what each source plays (D101): the Operator's, as play
    var full = canOp(), d = null, canvas = null, drag = null, lastSend = 0, waiting = null;      // the mapping is the Operator's (D80)
    // Answers can arrive out of order (the first state read can land after a change already drawn): each request is
    // numbered, and an answer older than one already drawn is not drawn.
    var asked = 0, shown = 0;
    function mapApi(method, body) {
      var n = ++asked;
      return api(method, '/api/mapper', body).then(function (r) {
        r.stale = n < shown;
        if (r.ok && !r.stale) shown = n;
        return r;
      });
    }
    function selected() { return d && d.surfaces.filter(function (s) { return s.id === d.edit.selected; })[0]; }
    function send(b, done) {        // done(): the box took it; called before the card is drawn again
      return mapApi('POST', b).then(function (r) {
        if (r.ok && done) done();
        if (!document.getElementById('mapcard')) return r;
        if (!r.ok) { say(r.data.error || 'Could not change the mapping', true); if (d) draw(d); return r; }
        say(''); if (!r.stale) draw(r.data); return r;
      });
    }
    function watch() {       // the show picture is built in the background: follow it until it is on
      clearTimeout(waiting);
      if (!d || d.status.state !== 'building') return;
      waiting = setTimeout(function () {
        mapApi('GET').then(function (r) {
          if (r.ok && !r.stale && document.getElementById('mapcard')) draw(r.data);
        });
      }, 1200);
    }
    function geometry() {
      var pic = d.edit.target === 'picture', cw = canvas.clientWidth || 320;
      var ch = Math.round(cw * d.screen[1] / d.screen[0]);
      return { pic: pic, cw: cw, ch: ch, sx: cw / (pic ? 1 : d.screen[0]), sy: ch / (pic ? 1 : d.screen[1]) };
    }
    function corners(s, pic) { return pic ? s.tex : s.vertices; }
    // The display draws in the look's colours (PROPOSALS 6): the page behind, the text, the quiet text and the area's
    // accent, read from the CSS at each paint, so a change of look or area follows at once.
    function mapColours(el) {
      var cs = getComputedStyle(el), v = function (n, d) { return (cs.getPropertyValue(n) || '').trim() || d; };
      return { bg: v('--bg', '#111'), fg: v('--fg', '#eee'), mu: v('--mu', '#808080'), ac: v('--ac', '#ffd800'), ink: v('--ink', '') || v('--ac', '#ffd800'), sans: v('--sans', 'sans-serif') };
    }
    function paint() {
      if (!canvas || !d) return;
      var gm = geometry(), dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(gm.cw * dpr); canvas.height = Math.round(gm.ch * dpr); canvas.style.height = gm.ch + 'px';
      var g = canvas.getContext('2d'), k = mapColours(canvas);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = k.bg; g.fillRect(0, 0, gm.cw, gm.ch);
      if (gm.pic) { g.fillStyle = k.mu; g.font = '12px ' + k.sans; g.fillText('The picture: drag the corners of the part this surface shows', 8, 16); }
      d.surfaces.slice().reverse().forEach(function (s) {
        var sel = s.id === d.edit.selected;
        if (gm.pic && !sel) return;
        var pts = gm.pic ? s.tex : mapOutline(s);
        g.beginPath();
        pts.forEach(function (p, i) { if (i) g.lineTo(p[0] * gm.sx, p[1] * gm.sy); else g.moveTo(p[0] * gm.sx, p[1] * gm.sy); });
        g.closePath();
        // the chosen surface: a band of the area's colour under a line of --ink, the colour that reads as a thin line
        // (Signal light's accent alone is too faint on its page); one that is on: the text colour; one that is off:
        // quiet and dashed, so it does not rest on colour
        if (sel) { g.strokeStyle = k.ac; g.lineWidth = 5; g.stroke(); }
        g.strokeStyle = sel ? k.ink : (s.on ? k.fg : k.mu); g.lineWidth = sel ? 1.5 : 1;
        g.setLineDash(sel || s.on ? [] : [4, 4]);
        g.stroke();
        g.setLineDash([]);
        if (!gm.pic) { g.fillStyle = sel ? k.ink : g.strokeStyle; g.font = '11px ' + k.sans; g.fillText(s.name, pts[0][0] * gm.sx + 6, pts[0][1] * gm.sy + 14); }
        if (sel) corners(s, gm.pic).forEach(function (p, i) {
          var on = !mapUi.whole && i === d.edit.corner;
          g.fillStyle = on ? k.fg : k.ac;                // (a corner: the area's colour ringed in --ink; the one being moved: the text colour, larger)
          g.beginPath(); g.arc(p[0] * gm.sx, p[1] * gm.sy, on ? 7 : 4, 0, 7); g.fill();
          g.strokeStyle = on ? k.ac : k.ink; g.lineWidth = on ? 2 : 1.5; g.stroke();
        });
      });
    }
    function toModel(e) {
      var r = canvas.getBoundingClientRect(), gm = geometry();
      return { x: (e.clientX - r.left) / gm.sx, y: (e.clientY - r.top) / gm.sy, gm: gm };
    }
    function nearest(pt) {
      var best = null, gm = pt.gm, order = d.surfaces.slice();
      var s0 = selected();
      if (s0) order = [s0].concat(order.filter(function (s) { return s !== s0; }));
      order.forEach(function (s) {
        if (gm.pic && s !== s0) return;
        corners(s, gm.pic).forEach(function (p, i) {
          var dx = (p[0] - pt.x) * gm.sx, dy = (p[1] - pt.y) * gm.sy, dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 22 && (!best || dist < best.dist - 0.01)) best = { s: s, i: i, dist: dist };
        });
      });
      return best;
    }
    function inside(pt, poly) {
      var c = false;
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        var a = poly[i], b = poly[j];
        if ((a[1] > pt.y) !== (b[1] > pt.y) && pt.x < a[0] + (pt.y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) c = !c;
      }
      return c;
    }
    // One request at a time, the newest position next: the box never gets a flood, and an old position can never
    // land after the last one. While not editing, only the final position is sent (each change rebuilds the show).
    var inflight = false, queued = null;
    function place(final) {
      var now = Date.now();
      if (!final && (!d.edit.on || now - lastSend < 120)) return;
      lastSend = now;
      var s = drag.s, p = corners(s, d.edit.target === 'picture')[drag.i];
      var b = { action: 'place', id: s.id, target: d.edit.target, corner: drag.i, x: p[0], y: p[1] };
      queued = { b: b, final: final || !!(queued && queued.final) };
      if (!inflight) sendQueued();
    }
    function sendQueued() {
      var q = queued;
      queued = null;
      if (!q) { inflight = false; return; }
      inflight = true;
      mapApi('POST', q.b).then(function (r) {
        if (queued) return sendQueued();      // a newer position arrived meanwhile: send that, show its answer
        inflight = false;
        after(r, q.final);
      });
    }
    function after(r, final) {
      if (!document.getElementById('mapcard')) return;
      if (!r.ok) { say(r.data.error || 'Could not move that corner', true); mapApi('GET').then(function (x) { if (x.ok && !x.stale) draw(x.data); }); }
      else if (final && !r.stale) { say(''); draw(r.data); }
    }
    // Every answer rebuilds the card, and one can arrive while a name is being typed or the canvas is being moved
    // with the arrow keys: the control in use keeps the cursor, and a field what was typed into it.
    // While a question is open in the card (a Delete or a Remove), an answer is kept and drawn once it has closed,
    // so the card never shows an older state than the node's; a newer draw drops the kept one.
    var late = null, lateTimer = null;
    function draw(data) {
      clearTimeout(lateTimer);
      if (asking(body)) {
        if (!late || data !== d) late = data;      // a redraw of the card's own state never displaces a kept answer
        lateTimer = setTimeout(function () { if (late && body.isConnected) draw(late); }, 500);
        return;
      }
      late = null;
      keepCursor(body, function () { build(data); });
    }
    // the Sources strip learns the box's number of sources every few seconds: Shows is drawn again when it differs
    S.mapSources = function (n) {
      if (!body.isConnected) { S.mapSources = null; return; }
      if (d && d.sources !== n && !drag) { d.sources = n; draw(d); }
    };
    // The screen as a desk (the owner, 2026-10-10: room to design the layout, and a place for what each surface
    // will get later). The display is drawn at its own aspect, as large as the room above the strip allows, with
    // what acts on the whole display under it: Mapping on, Edit on the display, Screen or Picture corners, Test
    // pattern. The tools stand in a column beside it from 900 px of room (under it on a phone), which scrolls by
    // itself: the surfaces, then the chosen surface's own panel (#mapsurface: its corners, name and grid; a source,
    // a mask or an effect per surface would be rows of this panel, mctl/MAPPER.md), then the saved mappings. Every
    // control keeps the id and the words it had; the inventory holds them.
    function build(data) {
      d = data;
      body.textContent = '';
      var st = d.status, s = selected();
      var words = { off: 'Mapping is off', building: 'Preparing the mapped picture...', on: 'Mapping is on', editing: 'Editing on the display', error: 'Problem: ' + st.message };
      var stage = h('div', { class: 'card mapstage', id: 'mapstage' }, h('div', { class: 'k', text: 'Projection mapping (beta)' }));
      body.appendChild(stage);
      stage.appendChild(h('div', { class: 'hint', id: 'mapstatus', text: (words[st.state] || st.state) + ' · screen ' + d.screen[0] + 'x' + d.screen[1] + ' · ' + d.surfaces.length + ' surface' + (d.surfaces.length === 1 ? '' : 's') }));
      // Mapping mode from a controller (D75): everyone who looks at the stage sees that it is on, directly under the
      // display (above it, its three lines pushed the display under the strip); full access holds the switch that
      // allows it, further down the stage with what acts on the whole mapping.
      var rc = d.controllers || {};
      var remote = rc.mode ? h('div', { class: 'msg', id: 'mapremoteon', role: 'status', text: 'A controller is adjusting the mapping (mapping mode): it chooses a surface and a corner and nudges it, ' +
        rc.step + ' px a step. It uses "Edit on the display" and the surface and corner chosen here, so those move while it lasts; ' +
        'afterwards they are as you had them. It ends by itself ' + Math.ceil(rc.seconds_left / 60) + ' min after the last nudge.' }) : null;
      var testRow = h('div', { class: 'row', id: 'maptest' }, testPattern(), h('span', { class: 'hint grow', text: 'Colour bars in place of what plays, to line the projector up' }));
      if (!full) { if (remote) stage.appendChild(remote); stage.appendChild(testRow); watch(); return; }
      canvas = h('canvas', { class: 'mapcanvas', id: 'mapcanvas', tabindex: '0', 'aria-label': 'Mapping editor: drag a corner, or use the arrows beside it' });
      canvas.repaint = paint;          // (a new look: drawn again in its colours once its stylesheet has loaded, see the mctl-look listener above mapperCard)
      canvas.style.setProperty('--mapaspect', String(d.screen[0] / Math.max(1, d.screen[1])));
      stage.appendChild(canvas);
      if (remote) stage.appendChild(remote);
      stage.appendChild(h('div', { class: 'row' },
        h('button', { class: 'btn grow' + (d.on ? ' on' : ''), id: 'mapon', 'aria-pressed': d.on ? 'true' : 'false', text: d.on ? 'Mapping on' : 'Mapping off',
          onclick: function () { send({ action: 'on', on: !d.on }); } }),
        h('button', { class: 'btn grow' + (d.edit.on ? ' on' : ''), id: 'mapedit', 'aria-pressed': d.edit.on ? 'true' : 'false', text: d.edit.on ? 'Editing on the display' : 'Edit on the display',
          onclick: function () { send({ action: 'edit', on: !d.edit.on }); } })));
      stage.appendChild(h('div', { class: 'row' }, [['screen', 'Screen corners'], ['picture', 'Picture corners']].map(function (t) {
        return h('button', { class: 'btn small grow' + (d.edit.target === t[0] ? ' on' : ''), id: 'maptarget-' + t[0], text: t[1], 'aria-pressed': d.edit.target === t[0] ? 'true' : 'false',
          onclick: function () { send({ action: 'edit', target: t[0] }); } });
      })));
      stage.appendChild(testRow);
      // D90: the screen's mode changed to another shape under this mapping (16:9 to 4:3, say): its corners were
      // moved to fit, each way on its own, so shapes are squeezed. Said until the mapping is next changed.
      if (d.reshaped && d.made_at) stage.appendChild(h('div', { class: 'hint warn', id: 'mapreshaped', role: 'status',
        text: 'This mapping was made on a ' + d.made_at[0] + ' x ' + d.made_at[1] + ' screen, another shape than this one (' + d.screen[0] + ' x ' + d.screen[1] + '). Its corners were moved to fit, so shapes may be squeezed: check each surface on the screen.' }));
      stage.appendChild(h('div', { class: 'hint', text: 'Masks: add them under Overlay pictures on Shape > Picture (PNGs, black where no light should fall). Several can be on at once; the node combines them into one picture, in screen space, over the mapping. Map at 1920x1080 or less on a Pi 4; at 2560x1440 it drops frames.' }));
      // the owner's switch for mapping mode (D75): in the stage, with the other controls that act on the whole mapping.
      // The mapping is an Operator's since D80; this switch stays the Owner's (the box refuses it to anyone else), so
      // an Operator reads how it stands and has nothing to press
      if (!can('full')) stage.appendChild(h('div', { class: 'hint', id: 'mapremotestate', text: 'Controllers may adjust the mapping: ' + (rc.allow ? 'on' : 'off') + '. The owner switches it.' }));
      else stage.appendChild(toggle('mapremote', 'Controllers may adjust the mapping', !!rc.allow, function (v) {
        api('POST', '/api/mapper/remote', { allow: v }).then(function (r) {
          if (!document.getElementById('mapcard')) return;
          if (!r.ok) { say(r.data.error || 'Could not change that', true); if (d) draw(d); return; }
          say(v ? 'A MIDI controller or OSC can now enter mapping mode.' : 'Controllers cannot change the mapping.'); draw(r.data);
        });
      }, 'Off unless you switch it on. With it on, whoever is at a MIDI controller (or sends OSC) can enter mapping mode and move the corners of this mapping; nothing moves outside that mode.'));
      var tools = h('div', { class: 'card maptools', id: 'maptools' });
      body.appendChild(tools);
      canvas.addEventListener('pointerdown', function (e) {
        var pt = toModel(e), hit = nearest(pt);
        if (hit) {
          drag = { s: hit.s, i: hit.i };
          if (hit.s.id !== d.edit.selected || hit.i !== d.edit.corner) { d.edit.selected = hit.s.id; d.edit.corner = hit.i; mapUi.whole = false; paint(); }
          try { canvas.setPointerCapture(e.pointerId); } catch (x) { /* older browsers */ }
          e.preventDefault();
          return;
        }
        if (pt.gm.pic) return;
        var under = d.surfaces.filter(function (s) { return inside(pt, mapOutline(s)); })[0];
        if (under && under.id !== d.edit.selected) send({ action: 'edit', selected: under.id });
      });
      canvas.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var pt = toModel(e), p = corners(drag.s, pt.gm.pic)[drag.i];
        p[0] = pt.gm.pic ? Math.min(1, Math.max(0, pt.x)) : Math.round(pt.x);
        p[1] = pt.gm.pic ? Math.min(1, Math.max(0, pt.y)) : Math.round(pt.y);
        paint(); place(false);
      });
      canvas.addEventListener('pointerup', function () { if (drag) { place(true); drag = null; } });
      canvas.addEventListener('keydown', function (e) {
        var k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (k && selected()) { e.preventDefault(); nudge(k[0], k[1]); }
      });
      // the canvas follows its room (a resize of the window, a column that comes or goes): drawn again at its new width
      if (window.ResizeObserver) {
        var painted = 0;
        new ResizeObserver(function () {
          if (!canvas.isConnected || canvas.clientWidth === painted) return;
          painted = canvas.clientWidth; paint();
        }).observe(canvas);
      }
      function nudge(dx, dy) {
        var s1 = selected();
        if (!s1) return say('Add or choose a surface first.', true);
        send({ action: 'move', id: s1.id, target: d.edit.target, corner: mapUi.whole ? -1 : d.edit.corner, dx: dx * mapUi.step, dy: dy * mapUi.step });
      }
      // the surfaces: add one, and the list (the first is on top)
      tools.appendChild(h('div', { class: 'k', text: 'Surfaces' + (d.surfaces.length ? ' (the first is on top)' : '') }));
      tools.appendChild(h('div', { class: 'row' }, [['quad', '+ Quad'], ['triangle', '+ Triangle'], ['grid', '+ Grid']].map(function (t) {
        return h('button', { class: 'btn small grow', id: 'mapadd-' + t[0], text: t[1], disabled: d.surfaces.length >= d.limits.surfaces,
          onclick: function () { send({ action: 'add', type: t[0] }); } });
      })));
      var list = h('div', { class: 'list', id: 'maplist' });
      d.surfaces.forEach(function (x, i) {
        list.appendChild(h('div', { class: 'item map-entry' + (x.id === d.edit.selected ? ' on' : '') },
          h('button', { class: 'linkish', text: x.name + ' (' + x.type + (x.type === 'grid' ? ' ' + x.cols + 'x' + x.rows : '') + ')' + (x.source > 1 ? ', Source ' + x.source : '') + (x.on ? '' : ', hidden'), 'aria-label': 'Choose ' + x.name,
            onclick: function () { send({ action: 'edit', selected: x.id }); } }),
          h('span', { class: 'row' },
            h('button', { class: 'btn small', text: 'Up', 'aria-label': 'Up: bring ' + x.name + ' forward', disabled: i === 0, onclick: function () { send({ action: 'order', id: x.id, dir: 'up' }); } }),
            h('button', { class: 'btn small', text: 'Down', 'aria-label': 'Down: send ' + x.name + ' back', disabled: i === d.surfaces.length - 1, onclick: function () { send({ action: 'order', id: x.id, dir: 'down' }); } }),
            h('button', { class: 'btn small', text: x.on ? 'Hide' : 'Show', 'aria-label': (x.on ? 'Hide ' : 'Show ') + x.name, onclick: function () { send({ action: 'show', id: x.id, on: !x.on }); } }),
            h('button', { class: 'btn small', text: 'Remove', 'aria-label': 'Remove ' + x.name, onclick: function (e) {
              confirmRow('Remove ' + x.name + '? Its corners are lost.', 'Remove', 'Keep it', function () { send({ action: 'remove', id: x.id }); }, e.currentTarget);
            } }))));
      });
      if (!d.surfaces.length) list.appendChild(h('div', { class: 'hint', text: 'No surface yet. Add one, then drag its corners on the display above.' }));
      tools.appendChild(list);
      // the chosen surface's own panel
      if (s) {
        var n = corners(s, d.edit.target === 'picture').length;
        var panel = h('div', { class: 'mapsurface', id: 'mapsurface' },
          h('div', { class: 'k', text: 'Chosen surface' }),
          h('div', { class: 'hint', id: 'mapsel', text: 'Chosen: ' + s.name + (mapUi.whole ? ', the whole surface' : ', corner ' + (d.edit.corner + 1) + ' of ' + n) }));
        var step = h('select', { class: 'text-input', id: 'mapstep', 'aria-label': 'Step in pixels' }, [1, 10, 50].map(function (v) {
          return h('option', { value: String(v), text: v + ' px', selected: v === mapUi.step });
        }));
        step.addEventListener('change', function (e) { mapUi.step = +e.target.value; });
        panel.appendChild(h('div', { class: 'row nudge' },
          h('button', { class: 'btn small', id: 'mapleft', text: 'Left', 'aria-label': 'Left: move left', onclick: function () { nudge(-1, 0); } }),
          h('button', { class: 'btn small', id: 'mapup', text: 'Up', 'aria-label': 'Up: move up', onclick: function () { nudge(0, -1); } }),
          h('button', { class: 'btn small', id: 'mapdown', text: 'Down', 'aria-label': 'Down: move down', onclick: function () { nudge(0, 1); } }),
          h('button', { class: 'btn small', id: 'mapright', text: 'Right', 'aria-label': 'Right: move right', onclick: function () { nudge(1, 0); } }),
          step));
        panel.appendChild(h('div', { class: 'row' },
          h('button', { class: 'btn small grow', id: 'mapnext', text: 'Next corner', disabled: mapUi.whole,
            onclick: function () { send({ action: 'edit', corner: (d.edit.corner + 1) % n }); } }),
          h('button', { class: 'btn small grow' + (mapUi.whole ? ' on' : ''), id: 'mapwhole', 'aria-pressed': mapUi.whole ? 'true' : 'false', text: 'Move the whole surface',
            onclick: function () { mapUi.whole = !mapUi.whole; draw(d); } })));
        var nm = h('input', { class: 'text-input', id: 'mapname', 'aria-label': 'Surface name', maxlength: 40, value: s.name });
        panel.appendChild(h('div', { class: 'row' }, nm, h('button', { class: 'btn small', id: 'maprename', text: 'Rename',
          onclick: function () { send({ action: 'rename', id: s.id, name: nm.value.trim() }); } })));
        // What the surface shows (D101): Source 1, the player's picture, or on the New renderer another source.
        // A source the box does not run now stays chosen (the mapping outlives a switch of the renderer) and is said.
        var have = Math.max(1, d.sources || 1), mine = s.source || 1, choices = [];
        for (var k = 1; k <= Math.max(have, mine); k++) choices.push(k);
        var shows = h('select', { class: 'text-input', id: 'mapsource', 'aria-label': 'What ' + s.name + ' shows' }, choices.map(function (k) {
          return h('option', { value: String(k), text: 'Source ' + k + (k === 1 ? ' (the player)' : ''), selected: k === mine });
        }));
        shows.addEventListener('change', function () { send({ action: 'source', id: s.id, source: +shows.value }); });
        panel.appendChild(h('div', { class: 'row' }, h('span', { class: 'k', text: 'Shows' }), shows));
        if (mine > have) panel.appendChild(h('div', { class: 'hint warn', id: 'mapsourcenote', role: 'status', text: 'Source ' + mine + ' needs the New renderer' +
          (have > 1 ? ' with ' + mine + ' sources (it runs ' + have + ')' : '') + ': until then this surface shows Source 1.' }));
        else if (have < 2) panel.appendChild(h('div', { class: 'hint', id: 'mapsourcenote', text: 'Sources 2 and up need the New renderer (Setup > Renderer).' }));
        if (s.type === 'grid') {
          var sizes = [1, 2, 3, 4, 5, 6, 7, 8];
          var cols = h('select', { class: 'text-input', id: 'mapcols', 'aria-label': 'Columns' }, sizes.map(function (v) { return h('option', { value: String(v), text: v + ' columns', selected: v === s.cols }); }));
          var rows = h('select', { class: 'text-input', id: 'maprows', 'aria-label': 'Rows' }, sizes.map(function (v) { return h('option', { value: String(v), text: v + ' rows', selected: v === s.rows }); }));
          panel.appendChild(h('div', { class: 'row' }, cols, rows, h('button', { class: 'btn small', id: 'mapgrid', text: 'Set grid',
            onclick: function () { send({ action: 'grid', id: s.id, cols: +cols.value, rows: +rows.value }); } })));
          panel.appendChild(h('div', { class: 'hint', text: 'Changing the grid size spreads the points evenly again.' }));
        }
        tools.appendChild(panel);
      }
      // the saved mappings
      tools.appendChild(h('div', { class: 'k', text: 'Saved mappings (' + d.sets.length + ' of ' + d.limits.sets + ')' }));
      if (d.sets.length) {
        var pick = h('select', { class: 'text-input', id: 'mapsets', 'aria-label': 'Saved mapping' }, d.sets.map(function (n) { return h('option', { value: n, text: n }); }));
        tools.appendChild(h('div', { class: 'row' }, pick,
          h('button', { class: 'btn small', id: 'mapload', text: 'Load', onclick: function () { send({ action: 'load', name: pick.value }); } }),
          h('button', { class: 'btn small', id: 'mapdelete', text: 'Delete', onclick: function (e) {
            var name = pick.value;
            confirmRow('Delete the saved mapping ' + name + '?', 'Delete', 'Keep it', function () { send({ action: 'delete', name: name }); }, e.currentTarget);
          } })));
      }
      // The name being typed lives in mapUi.name (every keystroke), so each rebuild starts from it and keepCursor
      // leaves the text alone (data-kept). It is emptied when the box has taken the Save and BEFORE the card is
      // drawn again: emptied afterwards, a field that still had the cursor (a tapped button does not take it on
      // Safari) showed the saved name again while a second Save would have sent an empty one.
      var setName = h('input', { class: 'text-input', id: 'mapsetname', 'aria-label': 'Name for this mapping', placeholder: 'Name, e.g. Main stage', maxlength: 40, value: mapUi.name, 'data-kept': 'card' });
      setName.addEventListener('input', function () { mapUi.name = setName.value; });
      tools.appendChild(h('div', { class: 'row' }, setName, h('button', { class: 'btn small', id: 'mapsave', text: 'Save',
        onclick: function () { send({ action: 'save', name: mapUi.name.trim() }, function () { mapUi.name = ''; }); } })));
      if (body.isConnected) paint();     // at once, so the canvas has its height and nothing below it jumps for a frame under a finger
      requestAnimationFrame(paint);
      watch();
    }
    mapApi('GET').then(function (r) {
      if (!document.getElementById('mapcard') || r.stale) return;
      if (r.ok) draw(r.data); else { body.textContent = ''; body.appendChild(h('div', { class: 'card' }, h('div', { class: 'hint', text: r.data.error || 'Not available' }))); }
    });
    return card;
  }

  // ---- media ----------------------------------------------------------
  // Live input: an HDMI capture stick or a webcam on USB, shown like a clip (the old panel's camera livefeed).
  function liveInputCard() {
    if (!can('live')) return null;
    var body = h('div', { class: 'list', id: 'inputbody' });
    var card = h('div', { class: 'card', id: 'inputcard', hidden: true }, h('div', { class: 'k sent', text: 'Live input (USB capture or camera)' }), body);
    api('GET', '/api/inputs').then(function (r) {
      if (!document.getElementById('inputcard') || !r.ok || !r.data.devices.length) return;
      card.hidden = false;
      var d = r.data;
      var dev = h('select', { class: 'text-input', id: 'inputdev', 'aria-label': 'Input' }, d.devices.map(function (x) { return h('option', { value: x.id, text: x.name + ' (' + x.id + ')' }); }));
      var mode = h('select', { class: 'text-input', id: 'inputmode', 'aria-label': 'Picture size' }, d.modes.map(function (m) { return h('option', { value: m, text: m }); }));
      body.appendChild(dev); body.appendChild(mode);
      body.appendChild(h('button', { class: 'btn on pri small', id: 'inputshow', text: d.running ? 'Show again' : 'Show live input', onclick: function () {
        say('Opening the input...');
        act('POST', '/api/play', { capture: { device: dev.value, mode: mode.value } }, function () { say('Showing the live input'); poll(); });
      } }));
      body.appendChild(h('div', { class: 'k', text: 'Playing anything else, or Stop, ends it. No sound from the input yet.' }));
    });
    return card;
  }
  function describeClip(name, i) {
    var parts = [];
    if (i.codec) parts.push(i.codec.toUpperCase() + (i.width ? ' ' + i.width + 'x' + i.height : '') + (i.fps ? ' ' + i.fps + ' fps' : ''));
    else parts.push('no picture');
    parts.push(i.audio ? 'sound: ' + i.audio : 'no sound');
    if (i.duration) parts.push(clock(i.duration));
    if (i.container) parts.push(i.container.split(',')[0]);
    var text = name + ': ' + parts.join(' \u00b7 ');
    if (i.advice && i.advice.length) text += '. Note: ' + i.advice.join(' ');
    return text;
  }
  // A copy from a USB drive runs on the box; this follows it until it is done.
  var importTimer = null;
  function watchImport(d) {
    clearTimeout(importTimer);
    var line = document.getElementById('importline');
    if (!line) return;
    line.textContent = '';
    if (d.active) {
      var pct = d.size ? Math.floor(100 * d.done / d.size) : 0;
      line.appendChild(document.createTextNode('Copying ' + d.name + ': ' + pct + '% (' + megabytes(d.done) + ' of ' + megabytes(d.size) + ') '));
      line.appendChild(h('button', { class: 'btn small', id: 'importcancel', text: 'Cancel', onclick: function () { act('POST', '/api/media/import/cancel', {}, watchImport); } }));
      importTimer = setTimeout(function () { api('GET', '/api/media/import').then(function (r) { if (r.ok) watchImport(r.data); }); }, 1000);
    } else if (d.error || d.result) {
      // Kept after the list is redrawn, until the next copy (a redraw used to wipe it at once).
      S.importNote = d.error ? 'Copy of ' + d.name + ' stopped: ' + d.error : d.name + ' is now on the node.';
      line.textContent = S.importNote;
      if (d.result && !d.seen) { d.seen = true; refreshMedia(); }
    }
  }
  function megabytes(n) { return n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : (n / 1048576).toFixed(1) + ' MB'; }
  function refreshMedia() {
    return api('GET', '/api/media').then(function (r) {
      if (!r.ok) return;
      S.media = r.data.files; S.mediaInfo = r.data;
      if (!S.uploading) redrawPart('library');  // a redraw would wipe the progress bars of uploads still running
    });
  }
  // Results are kept so the redraw after the last upload does not wipe an error message.
  function note(text) { S.uploadNotes = (S.uploadNotes || []).concat(text).slice(-8); }
  function uploadFile(file, bar, label, folder) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/media/upload?name=' + encodeURIComponent(file.name) + (folder ? '&folder=' + encodeURIComponent(folder) : ''));
      xhr.setRequestHeader('X-MCTL-Request', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = function (e) { if (e.lengthComputable) bar.style.width = Math.round(100 * e.loaded / e.total) + '%'; };
      xhr.onload = function () {
        var reply = {};
        try { reply = JSON.parse(xhr.responseText); } catch (e) { /* keep empty */ }
        label.textContent = file.name + (xhr.status === 200 ? ': done' : ': ' + (reply.error || 'failed (' + xhr.status + ')'));
        note(label.textContent);
        if (xhr.status === 200) bar.style.width = '100%';
        resolve(xhr.status === 200);
      };
      xhr.onerror = function () { label.textContent = file.name + ': connection lost'; note(label.textContent); resolve(false); };
      xhr.send(file);
    });
  }
  function media() {
    setTimeout(function () {
      var line = document.getElementById('importline');
      if (line && S.importNote) line.textContent = S.importNote;
      api('GET', '/api/media/import').then(function (r) { if (r.ok && r.data.active) watchImport(r.data); });
    }, 0);
    var info = S.mediaInfo || {};
    var full = canOp();           // uploading, renaming and deleting clips are the Operator's (D80)
    var details = info.details || S.media.map(function (n) { return { name: n, size: 0 }; });
    var uploads = h('div', { class: 'list', id: 'uploads' });
    (S.uploadNotes || []).forEach(function (t) { uploads.appendChild(h('div', { class: 'item' }, h('div', { class: 'k', text: t }))); });
    var pickFolder = '';          // the folder of a media drive the next files go into ('' picks it by the file's type)
    var picker = h('input', { type: 'file', id: 'filepick', multiple: true, hidden: true, 'aria-label': 'Choose video or image files',
      accept: 'video/*,image/*,audio/*,.mkv,.mov,.mp4,.avi,.webm,.m4v,.mpg,.mpeg,.ts,.wmv,.mp3,.wav,.flac,.ogg,.m4a,.aac,.opus' });
    var acceptAll = picker.accept;
    picker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(picker.files), folder = pickFolder;
      picker.value = '';
      S.uploading = (S.uploading || 0) + files.length;
      files.reduce(function (chain, file) {
        var bar = h('div', {}); var label = h('div', { class: 'k', text: file.name + ' (' + megabytes(file.size) + ')' });
        uploads.appendChild(h('div', { class: 'item' }, h('div', { class: 'grow' }, label, h('div', { class: 'progress' }, bar))));
        return chain.then(function () { return uploadFile(file, bar, label, folder); }).then(function () { S.uploading -= 1; });
      }, Promise.resolve()).then(refreshMedia);
    });
    // One row of the library. `group` is the folder of a media drive ("loops", "logos", ...) or '' for the node's own
    // media folder. d.name is what the node is told (it holds the folder); d.label is what is shown.
    function mediaRow(d, group) {
      var label = d.label || d.name;
      var isShader = group === 'shaders', isSvg = /\.svg$/i.test(label);
      var play = isShader
        ? h('button', { class: 'btn small', text: 'Play', 'aria-label': 'Play shader ' + label, disabled: !can('live') || !!d.error || !!d.unplayable, onclick: function () {
          act('POST', '/api/shaders/play', { id: label }, function () { say('Playing ' + label); poll(); });
        } })
        : h('button', Object.assign({ class: 'btn small', text: 'Play', disabled: (!can('live') && !canGuest()) || isSvg, onclick: function (e) {
          if (canGuest()) return guestSend('/api/play', { file: d.name }, 'Playing ' + label, e.currentTarget);      // a guest's own form (D80)
          act('POST', '/api/play', { file: d.name }, function () { say('Playing ' + label); poll(); });
        } }, group ? { 'aria-label': isSvg ? label + ' is laid over the picture, not played' : 'Play ' + label } : {}));      // the node's own list keeps the name Play
      var over = group === 'logos' && can('live') ? h('button', { class: 'btn small', text: 'Lay over picture', 'aria-label': 'Lay ' + label + ' over the picture', onclick: function () {
        // into the graphics store (the same checks as an upload), then a logo graphic that uses it; it is not shown until it is switched on
        act('POST', '/api/graphics/file', { import: d.name, replace: true }, function (r) {
          act('POST', '/api/graphics', { add: 'logo', set: { name: r.name.replace(/\.png$/i, ''), logo: { file: r.name } } }, function () {
            say(label + ' is a logo graphic now. Switch it on under Text and logos.');
          });
        });
      } }) : null;
      return h('div', { class: 'item', 'data-file': d.name },
        h('span', {}, label, h('br'), h('span', { class: 'k', text: d.size ? megabytes(d.size) : '' }),
          d.error ? h('div', { class: 'k err', text: 'Not loaded: ' + d.error }) : null,
          d.unplayable ? h('div', { class: 'k err', text: 'Cannot be played: ' + d.unplayable }) : null),
        h('span', { class: 'row' }, play, over,
          isShader || isSvg ? null : h('button', { class: 'btn small', text: 'Info', 'aria-label': 'Details of ' + label, onclick: function () {
            say('Reading ' + label + '...');
            act('POST', '/api/media/info', { name: d.name }, function (i) { say(describeClip(label, i)); });
          } }),
          full ? h('button', { class: 'btn small', text: 'Rename', onclick: function (e) {      // in place: no browser dialog
            var row = e.currentTarget.closest('.row');
            var to = h('input', { class: 'text-input', 'aria-label': 'New name for ' + label, value: label, autocomplete: 'off' });
            function back() { if (box.parentNode) box.parentNode.removeChild(box); row.hidden = false; }
            var box = h('div', { class: 'confirm renamebox' }, h('span', { text: 'New name' }), to, h('div', { class: 'row' },
              h('button', { class: 'btn on pri grow', text: 'Rename', onclick: function () {
                var name = to.value.trim();
                if (!name || name === label) return back();
                act('POST', '/api/media/rename', { name: d.name, new: name }, refreshMedia);
              } }),
              h('button', { class: 'btn grow', text: 'Cancel', onclick: back })));
            row.hidden = true;
            row.parentNode.insertBefore(box, row.nextSibling);
            to.focus();
          } }) : null,
          full ? h('button', { class: 'btn small del', text: 'Delete', onclick: function (e) {
            confirmRow('Delete ' + label + '? The file is removed from the ' + (group ? 'media drive' : 'node') + '.', 'Delete', 'Keep it', function () {
              act('POST', '/api/media/delete', { name: d.name }, refreshMedia);
            }, e.currentTarget);
          } }) : null));
    }
    var items = details.map(function (d) { return mediaRow(d, ''); });
    var groups = info.groups || null;      // a media drive is in: one card per folder (D152)
    var FOLDER_ACCEPT = { loops: 'video/*,audio/*,.mkv,.mov,.mp4,.avi,.webm,.m4v,.mpg,.mpeg,.ts,.wmv,.mp3,.wav,.flac,.ogg,.m4a,.aac,.opus', movies: 'video/*,audio/*,.mkv,.mov,.mp4,.avi,.webm,.m4v,.mpg,.mpeg,.ts,.wmv',
      stills: 'image/*,.png,.jpg,.jpeg,.bmp,.gif', logos: 'image/png,image/svg+xml,.png,.svg', shaders: '.fs' };
    var FOLDER_HINT = { loops: 'Short clips that repeat.', movies: 'Long videos.', stills: 'Pictures.', logos: 'PNG or SVG with transparency. Lay one over the picture, or play a PNG on its own.',
      shaders: 'ISF shaders (.fs). Each is checked before it can play; one that fails is listed with the reason and never loaded.' };
    var groupCards = groups ? groups.map(function (g) {
      var add = full ? h('button', { class: 'btn small', id: 'add-' + g.id, text: 'Add to ' + g.title, 'aria-label': 'Add files to ' + g.title, onclick: function () {
        pickFolder = g.id; picker.accept = FOLDER_ACCEPT[g.id] || ''; picker.click();
      } }) : null;
      return h('div', { class: 'card media-group', id: 'group-' + g.id, 'data-group': g.id },
        h('div', { class: 'row' }, h('div', { class: 'k sent grow', text: g.title + ' (' + g.files.length + ')' }), add),
        h('div', { class: 'k', text: FOLDER_HINT[g.id] || '' }),
        h('div', { class: 'list' }, g.files.length ? g.files.map(function (d) { return mediaRow(d, g.id); }) : h('div', { class: 'k', text: 'Nothing here yet.' })),
        g.truncated ? h('div', { class: 'k', text: 'Only the first ' + g.files.length + ' files are shown.' }) : null);
    }) : null;
    // Quick play (the old Video tab): everything in the folder, or the clips whose names start with a number
    // ("01_intro.mp4" is clip 01), looping or once. Uses the same presets as OSC and autostart.
    var numbers = [];
    S.media.forEach(function (n) { if (/^[a-z]+\//.test(n) && !/^loops\//.test(n)) return; var m = /^([0-9]{2})/.exec(n.replace(/^loops\//, '')); if (m && numbers.indexOf(m[1]) < 0) numbers.push(m[1]); });
    numbers.sort();
    var preset = function (name, label) { act('POST', '/api/play', { preset: name }, function (d) { say('Playing ' + label + ' (' + d.files + ' clip' + (d.files === 1 ? '' : 's') + ')'); poll(); }); };
    var numSel = numbers.length ? h('select', { class: 'text-input', id: 'numsel', 'aria-label': 'Clip number' }, numbers.map(function (n) { return h('option', { value: n, text: n + '_' }); })) : null;
    var quick = can('live') && S.media.length ? h('div', { class: 'card', id: 'quickplay' },
      h('div', { class: 'k', text: 'Play the whole folder' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn small grow', id: 'playall', text: 'Play all, loop', onclick: function () { preset('startless', 'all clips'); } }),
        h('button', { class: 'btn small grow', id: 'playallonce', text: 'Play all once', onclick: function () { preset('startlessonce', 'all clips once'); } }),
        h('button', { class: 'btn small grow', id: 'shuffleall', text: 'Shuffle all', onclick: function () {
          act('POST', '/api/play', { preset: 'startless', shuffle: true }, function (d) { say('Playing all clips in a random order (' + d.files + ')'); poll(); });
        } })),
      numbers.length ? h('div', { class: 'k', text: 'Play by number (files named 01_..., 02_...)' }) : null,
      numbers.length ? h('div', { class: 'row' }, numSel,
        h('button', { class: 'btn small grow', id: 'playnum', text: 'Loop', onclick: function () { preset('startless' + numSel.value, numSel.value + '_'); } }),
        h('button', { class: 'btn small grow', id: 'playnumonce', text: 'Once', onclick: function () { preset('startlessonce' + numSel.value, numSel.value + '_ once'); } })) : null) : null;
    // Slideshow (the old Presenter tab): the pictures of the media folder or of a USB drive, one after another.
    var imagesHere = S.media.filter(function (n) { return /\.(png|jpe?g|bmp|gif)$/i.test(n) && (!/^[a-z]+\//.test(n) || /^stills\//.test(n)); }).length;
    var drives = (info.usb || []).filter(function (d) { return d.files.some(function (f) { return /\.(png|jpe?g|bmp|gif)$/i.test(f.name); }); });
    var slideshow = null;
    if (can('live') && (imagesHere || drives.length)) {
      var src = h('select', { class: 'text-input', id: 'slidesrc', 'aria-label': 'Pictures from' },
        (imagesHere ? [h('option', { value: 'media', text: 'Media folder (' + imagesHere + ' pictures)' })] : []).concat(
          drives.map(function (d) { return h('option', { value: d.drive, text: 'USB drive ' + d.drive }); })));
      var secs = h('select', { class: 'text-input', id: 'slidesecs', 'aria-label': 'Each picture for' },
        [[0.1, 'fastest (0.1 s)'], [1, '1 second'], [2, '2 seconds'], [5, '5 seconds'], [10, '10 seconds'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute']].map(function (o) {
          return h('option', { value: o[0], text: 'Each picture for ' + o[1], selected: o[0] === 5 });
        }));
      var end = h('select', { class: 'text-input', id: 'slideend', 'aria-label': 'After the last picture' },
        [['loop', 'Then start again'], ['hold', 'Then keep the last picture'], ['stop', 'Then black']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
      var mix = h('input', { type: 'checkbox', id: 'slideshuffle' });
      slideshow = h('div', { class: 'card', id: 'slideshow' },
        h('div', { class: 'k', text: 'Slideshow' }), src, secs, end,
        h('label', { class: 'row', for: 'slideshuffle' }, mix, h('span', { text: 'Random order' })),
        h('button', { class: 'btn on pri small', id: 'slidestart', text: 'Start slideshow', onclick: function () {
          act('POST', '/api/play', { slideshow: { source: src.value, seconds: parseFloat(secs.value), ending: end.value, shuffle: mix.checked } }, function (d) {
            say('Slideshow: ' + d.images + ' pictures'); poll();
          });
        } }),
        h('div', { class: 'k', text: 'Prev and Next on the strip at the foot of the screen step through the pictures.' }));
    }
    return h('div', { class: 'screen', id: 'libraryscreen' },
      h('div', { class: 'row libhead' }, h('button', { class: 'btn small', text: 'Refresh', onclick: refreshMedia })),
      info.media_drive && info.media_drive.text ? h('div', { class: 'card', id: 'mediadrive' }, h('div', { class: 'k', text: info.media_drive.text })) : null,
      quick,
      liveInputCard(),
      slideshow,
      full ? h('div', { class: 'card' },
        h('div', { class: 'k', id: 'freeline', text: (info.free !== undefined ? megabytes(info.free) + ' free' : '') + (info.max_upload ? ' \u00b7 largest file ' + megabytes(info.max_upload) : '') }),
        picker, h('button', { class: 'btn on pri', id: 'uploadbtn', text: groups ? 'Upload files' : 'Upload clips', onclick: function () { pickFolder = ''; picker.accept = acceptAll + (groups ? ',.svg,.fs' : ''); picker.click(); } }), uploads) : null,
      groupCards ? groupCards : h('div', { class: 'card' }, h('div', { class: 'list' }, items.length ? items : h('div', { class: 'k', text: 'No clips yet. Upload some, or play them straight from a USB drive.' }))),
      (info.usb || []).map(function (drive) {
        return h('div', { class: 'card usb-drive', 'data-drive': drive.drive },
          h('div', { class: 'k sent', text: 'USB drive: ' + drive.drive + ' (read only, plays straight from the drive)' }),
          info.autostart_usb ? h('div', { class: 'k', text: 'Autostart is set to play USB drives: plugging one in starts it, even during a show.' }) : null,
          h('div', { class: 'list' }, drive.files.length ? drive.files.map(function (f) {
            var have = S.media.indexOf(f.name) >= 0;
            return h('div', { class: 'item' },
              h('span', {}, f.name, h('br'), h('span', { class: 'k', text: megabytes(f.size) + (have ? ' \u00b7 also on the node' : '') })),
              h('span', { class: 'row' },
                h('button', { class: 'btn small', text: 'Play', 'aria-label': 'Play ' + f.name + ' from USB', disabled: !can('live'),
                  onclick: function () { act('POST', '/api/play', { usb: drive.drive + '/' + f.name }, function () { say('Playing ' + f.name); poll(); }); } }),
                canOp() ? h('button', { class: 'btn small', text: have ? 'Copy again' : 'Copy to the node', 'aria-label': 'Copy ' + f.name + ' to the node',
                  onclick: function (e) {
                    function copy() {
                      S.importNote = '';
                      act('POST', '/api/media/import', { usb: drive.drive + '/' + f.name, replace: have }, function (d) { watchImport(d); });
                    }
                    if (!have) return copy();
                    confirmRow(f.name + ' is already on the node. Replace it with the one on the USB drive?', 'Replace', 'Keep it', copy, e.currentTarget);
                  } }) : null));
          }) : h('div', { class: 'k', text: 'No video or image files at the top of this drive.' })));
      }),
      h('div', { class: 'k', id: 'importline', role: 'status' }));
  }

  // ---- system ---------------------------------------------------------
  // A short index of rows in three groups, and one page per row. S.sys is the open page (null: the index).
  // Each row can say how it is doing (a chip and a sentence), worked out from the same GET calls the cards use.
  var confirmTimer = null, pageStateTimer = null;
  var CHIPS = { off: 'Off', setup: 'Set up', ready: 'Ready', active: 'Active', problem: 'Problem', check: 'Check' };
  var SYS_GROUPS = [['everyday', 'Everyday'], ['show', 'Show tools'], ['box', 'This node']];
  function mod(id) { return S.modules.filter(function (x) { return x.id === id; })[0]; }
  function plural(n, word, many) { return n + ' ' + (n === 1 ? word : (many || word + 's')); }
  function st(chip, text) { return { chip: chip, text: text }; }
  // The names the panel had for its five tabs before the Workspace shell (D65), and for the Controls screen that
  // the shell had until D72, and the screen each now leads to: go() takes them too, so anything that still says
  // "live", "mix" or "controls" lands where those controls are. (Controls held the effect's strip, the playing
  // shader's strip, Speed and Loop: the effect is on Shape > Effect, and Speed and Loop are on the strip at the foot
  // of every screen.)
  var OLD_TABS = { live: 'play/pads', mix: 'shape/picture', media: 'play/library', system: 'setup/index', room: 'room/scenes',
    controls: 'shape/effect', 'shape/controls': 'shape/effect' };
  // The Room screen (room.js) builds all of its cards at once. Each belongs to one screen of the Room area, and the
  // set-up card to Setup > Room: the cards are put into a column per screen (roomDesk()), or marked and the ones of
  // another screen hidden, not left out (roomInPage()), so room.js finds every one of them as before.
  var ROOM_PARTS = { roomambience: 'scenes', roomamboff: 'scenes', roomscenes: 'scenes', roomgroups: 'walls', guestlockcard: 'guests', roomletin: 'guests', roomfeedback: 'scenes', roomsetup: 'setup' };
  // The Room area: room.js's one build, its cards in the columns of the area's desk. The title is the shell's; a
  // guest's "View only" stays, above the columns. The element keeps its id, which the stylesheet and room.js know.
  function roomDesk(mine) {
    var el = window.mctlRoom.screen(roomCtx());
    var top = el.querySelector('.top'), msg = el.querySelector('#msg'), cols = {}, rest = [];
    if (msg && msg.parentNode === el) el.removeChild(msg);
    if (top && top.parentNode === el) {
      var h1 = top.querySelector('h1');
      if (h1) top.removeChild(h1);
      if (top.children.length) top.className = 'row roomnote'; else el.removeChild(top);
    }
    mine.forEach(function (x) { cols[x.part] = column(x, h('div', { class: 'screen roompart' })); });
    Array.prototype.slice.call(el.children).forEach(function (x) {
      var part = ROOM_PARTS[x.id];
      if (cols[part]) cols[part].lastChild.appendChild(x);
      else if (part) { x.hidden = true; rest.push(x); }       // the set-up card (Setup > Room), and Guests for a device that has no such screen
    });
    // a guest's own card (D80), or the line that says the room is locked: first in Scenes
    // (the locked line first; his card under the scenes, which are what he came for and are his own buttons now)
    var note = guestNote('room'), part = cols.scenes && cols.scenes.lastChild, after = part && note && note.id === 'guestcard' && part.querySelector(':scope > #roomscenes');
    if (note && part) part.insertBefore(note, after ? after.nextSibling : part.firstChild);
    mine.forEach(function (x) { el.appendChild(cols[x.part]); });
    rest.forEach(function (x) { el.appendChild(x); });       // (after the columns: what is first in the page is what is shown)
    el.className = 'desk';
    el.setAttribute('data-area', 'room');
    el.setAttribute('data-cols', mine.length);
    return el;
  }
  // Setup > Room: the module's switch and the card that sets the room up (groups and scenes). The title and message
  // line are the page's, so the copies are taken out.
  function roomInPage() {
    var el = window.mctlRoom.screen(roomCtx());
    ['.top', '#msg'].forEach(function (sel) { var x = el.querySelector(sel); if (x && x.parentNode === el) el.removeChild(x); });
    el.className = 'roominpage';
    Array.prototype.forEach.call(el.children, function (x) { if (ROOM_PARTS[x.id]) x.hidden = ROOM_PARTS[x.id] !== 'setup'; });
    return el;
  }
  function sysRows() {
    var full = can('full'), op = canOp(), remote = !!(S.device && S.device.remote);
    var rows = [
      { id: 'health', group: 'top', name: 'Health', role: 'view', url: '/api/health',
        blurb: 'Whether the node is well: its power supply, temperature, the player and the helpers it needs, and each projector\'s own warnings.',
        body: function () { return can('full') ? [healthCard(), heartbeatCard(), eventsCard(), feedbackListCard()] : [healthCard()]; } },
      { id: 'projectors', group: 'everyday', name: 'Projectors', role: 'live', module: 'projector', url: '/api/projectors',
        blurb: 'Switch the projectors on the network on and off, choose their input, mute them, and see their state, lamp hours and warnings. On an Epson also freeze, brightness, Eco and the colour mode.',
        confirmOff: function (ask) { ask('The node stops checking the projectors. They stay as they are.'); },
        body: function () { return [projectorsCard(full)]; } },
      // (what staff had on this page before D65 is the Room area's screens. The groups and the scenes are set up here,
      // by the Owner and, since D80, by an Operator: room.js's set-up card, which the Room area leaves out.)
      { id: 'room', group: 'everyday', name: 'Room', role: 'op', module: 'room', url: '/api/room',
        blurb: 'For the people who run the room: scenes to tap, each wall on or off, its source and its mutes, and All off, on the Room screens. Here: the groups and the scenes. It needs Projectors to be on. Not yet tried on a real projector.',
        body: function () { return window.mctlRoom ? [roomInPage()] : []; } },
      { id: 'schedule', group: 'everyday', name: 'Schedule', role: 'op', module: 'scheduler', url: '/api/schedule',
        blurb: 'Play a clip, stop, black out or show the screen, start Vibes or switch the projectors at set times on chosen days. It uses the node\'s clock, so check the clock first.',
        steps: [scheduleStep()], offInner: true,
        body: function () { return [scheduleCard()]; } },
      { id: 'vibes', group: 'everyday', name: 'Shaders and Vibes', role: 'view', module: 'shaders', url: '/api/shaders',
        blurb: 'Moving pictures the node draws by itself, in place of a clip. Vibes plays them one after another, for as long as you like. Play one yourself and it is an instrument: its controls, presets and a controller are all on this page.',
        confirmOff: function (ask) {
          var pl = (S.status && S.status.player) || {};
          ask(pl.vibes || typeof pl.shader === 'string' ? 'Vibes is on the screen. Switching off stops it now.' : null);
        },
        body: function () { return window.mctlShaders ? [window.mctlShaders.page(shaderCtx())] : []; } },
      // An Operator gets this row too (D48, D80): the guest code and the guest link, the guests to remove, the lock on
      // guest controls, and nothing else.
      { id: 'access', group: 'everyday', name: 'People and codes', role: 'live', url: '/api/access', urlRole: 'live',
        blurb: full ? 'The phones and tablets paired with this node, codes for guests and operators, and the PIN.' :
          'Let a guest in from their own phone, with a code that stops working by itself.',
        body: accessCards },
      { id: 'sound', group: 'everyday', name: 'Sound', role: 'live', url: '/api/audio',
        blurb: 'How loud it is, where the sound comes out, and a test tone to check left and right.',
        plain: soundCards,
        body: function () { return soundCards().concat([audioCard(op)]); } },
      { id: 'autostart', group: 'show', name: 'At power-up', role: 'op', url: '/api/autostart',
        blurb: 'What the node plays by itself when it is powered up, with nobody at the panel.',
        body: function () { return [autostartCard(op)]; } },
      { id: 'streams', group: 'show', name: 'Streams', role: 'live', module: 'inputs-srt', url: '/api/streams',
        blurb: 'Save the addresses of network video streams (SRT, RTSP, RTMP) and play them like clips.',
        body: function () { return [streamsCard(full)]; } },
      { id: 'ndi', group: 'show', name: 'NDI\u00ae input', role: 'op', module: 'inputs-ndi', url: '/api/ndi',
        blurb: 'Show the picture of an NDI sender on the network (Resolume, MadMapper, OBS and others) like a clip. Beta: the picture has run once on a Pi 4. Sound from NDI is new and off until you choose it: measured on the test node, not yet confirmed by ear.',
        confirmOff: function (ask) { ndiWasOn = !!((S.status && S.status.player) || {}).ndi; ask(ndiWasOn ? 'The NDI picture comes off the screen now.' : null); },
        offSaid: function () { return ndiWasOn ? 'Switched off. The NDI picture came off the screen because the input was switched off.' : null; },
        body: function () { return ndiCards(full); } },
      { id: 'render', group: 'show', name: 'Render nodes', role: 'op', url: '/api/render', urlRole: 'op',
        blurb: 'Cue a laptop or GPU computer running Max/Jitter or another tool over OSC, and show its NDI picture. If its picture goes, the node goes back to what played before. Not yet tried with a real render node.',
        body: function () { return renderCards(full); } },
      { id: 'soundin', group: 'show', name: 'Sound reactivity', role: 'op', url: '/api/sound', urlRole: 'op',
        blurb: 'Let the picture follow the music: the level, the beat or a band of a capture device moves a shader input, and can go to other programs over OSC. The node analyses levels only; no sound is stored or sent. Not yet tried with a real audio input.',
        body: function () { return soundInCards(full); } },
      { id: 'ndisc', group: 'show', name: 'NDI\u00ae discovery server', role: 'full', module: 'ndi-discovery', url: '/api/ndi/discovery', urlRole: 'full',
        blurb: 'Run NDI\'s own Discovery Server on this node, so senders and receivers on a network you control find each other through it. The program is NDI\'s, not part of this node: someone with a keyboard or SSH puts it in place from your copy first. It is not a password: whatever can reach it can register with it and ask it. Switching it on makes the node listen on the network.',
        body: function () { return ndiscCards(); } },
      { id: 'mapping', group: 'show', name: 'Projection mapping', role: 'op', module: 'mapper', url: '/api/mapper',
        blurb: 'Bend the picture onto walls and objects: four-cornered shapes, triangles and grids for curved screens, up to 16, drawn with outlines on the display while you place them.',
        confirmOff: function (ask) { api('GET', '/api/mapper').then(function (r) { ask(r.ok && r.data.on ? 'The mapping comes off the screen now.' : null); }); },
        plain: function () { return [mapperCard()]; },         // a presenter had the card on Mix, without the page; Test pattern is in it
        body: function () { return [mapperCard()]; } },
      { id: 'graphics', group: 'show', name: 'Graphics', role: 'op', url: '/api/graphics', urlRole: 'live',
        blurb: 'Text and logos the node draws on the screen: a line to push from a phone, a DJ\'s name, a logo in a corner. Up to 8, each with its own Show and Hide, and Hide all for an emergency. Not yet tried on a real node.',
        body: function () { return graphicsCards(); } },
      { id: 'sync', group: 'show', name: 'Nodes in step', role: 'live', module: 'wall', url: '/api/sync',
        blurb: 'Several nodes play together: one server leads and the clients follow its clip, position, pause and blackout. Each node can also show one tile of a video wall.',
        confirmOff: function (ask) { api('GET', '/api/sync').then(function (r) { ask(r.ok && r.data.config.role !== 'off' ? 'The other nodes stop following.' : null); }); },
        body: function () { return [syncCard()]; } },
      { id: 'midi', group: 'show', name: 'MIDI controller', role: 'op', module: 'control-midi', url: '/api/midi', urlRole: 'op',
        blurb: 'Play pads, fade and mix from a USB pad controller, keyboard or fader box. A controller the node knows works as soon as it is plugged in. The node only listens; it sends nothing back.',
        steps: [flagStep('midi', '/api/midi', function (d) { return d.enabled; }, function (v) { return { enabled: v }; })],
        body: function () { return [midiControllers(), midiCard()]; } },
      { id: 'dmx', group: 'show', name: 'DMX lighting desk', role: 'full', module: 'control-dmx', url: '/api/dmx', urlRole: 'full',
        blurb: 'Control the node from a lighting desk or lighting software over the network (Art-Net or sACN): opacity, size, position, speed, volume, blackout and pads. The node only listens.',
        steps: [flagStep('dmx', '/api/dmx', function (d) { return d.enabled; }, function (v) { return { enabled: v }; })],
        body: dmxCard },
      { id: 'osc', group: 'show', name: 'OSC', role: 'full', url: '/api/osc',
        blurb: 'Control the node from TouchOSC, QLab, Resolume and other programs that send OSC messages over the network.',
        steps: [oscStep()],
        body: function () { return [oscCard(), oscStateCard()]; } },
      { id: 'network', group: 'box', name: 'Network', role: 'full', module: 'network', url: '/api/network', urlRole: 'full',
        blurb: 'Change the node\'s wired and Wi-Fi network: automatic, a fixed address, a direct cable, handing out addresses, joining a Wi-Fi network or making its own hotspot. Every change goes back by itself unless you confirm it.',
        body: function () { return [networkCard()]; } },
      { id: 'screen', group: 'box', name: 'Screen output', role: 'full', url: '/api/screen', urlRole: 'full',
        blurb: 'The size and rate the node sends to the screen or projector. Automatic picks the screen\'s own mode up to 1920 x 1200 at 60 Hz. A change is tried and goes back by itself unless you keep it.',
        body: function () { return [screenCard(), outputCard(), rendererCard()]; } },
      { id: 'updates', group: 'box', name: 'Updates', role: 'full', url: '/api/system',
        blurb: 'Install a newer version from a USB stick or an upload. Only updates signed with your key are taken, and a failed one goes back by itself.',
        body: function () { return [updateCard()]; } },
      { id: 'support', group: 'box', name: 'Remote support', role: 'full', url: '/api/support',
        blurb: 'Let someone you trust help from far away, for a set time. Nothing can reach the node until you allow it and start a session.',
        // the settings are filled in before it is allowed, so the card shows while the switch is off; a support
        // session itself may not change this (the server refuses), so it gets no switch
        steps: full && !remote ? [flagStep('support', '/api/support', function (d) { return !!(d.config && d.config.allowed); }, function (v) { return { allowed: v }; }, '/api/support/config')] : null,
        bodyWhenOff: true,
        body: function () { return [supportCard()]; } },
      { id: 'nodes', group: 'box', name: 'Nodes on this network', role: 'full',
        blurb: 'Whether this node tells other nodes on the network it is here and looks for them, for the Nodes list in the title bar, and which nodes open each other without a PIN.',
        body: function () { return [nodesSetupCard(), clusterCard()]; } },
      { id: 'https', group: 'box', name: 'Secure connection', role: 'full', url: '/api/https',
        blurb: 'The panel over https://, with a certificate you sign yourself and a root your own devices install once. Guests stay on http://.',
        body: httpsCards },
      { id: 'backup', group: 'box', name: 'Backup and reset', role: 'full',
        fact: function () { return remote ? 'Settings file, diagnostics' : 'Settings file, diagnostics, factory reset'; },
        blurb: 'Save or load this node\'s settings as a file, make a file for whoever is helping you, or start over.',
        body: function () {
          var cards = boxCareCards(), last = cards[cards.length - 1];
          if (last && last.id === 'resetcard') cards.splice(cards.length - 1, 0, h('h2', { class: 'danger-h', id: 'dangerhead', text: 'Danger' }));
          return cards;
        } },
      { id: 'look', group: 'box', name: 'Look', role: 'full',
        fact: function () { var t = S.themes.filter(function (x) { return S.theme && x.id === S.theme.name; })[0]; return t ? t.name : ''; },
        blurb: 'The panel\'s colours, on every paired device.',
        body: function () { return [appearanceCard()]; } },
      appRow(),
      { id: 'about', group: 'box', name: 'About and power', role: 'view', url: '/api/system',
        blurb: 'What this node is, its versions, storage, screens and clock, and restarting it.',
        body: aboutPage }
    ].filter(Boolean);
    // A module nobody gave a row still gets one, so it can always be switched.
    var known = rows.map(function (r) { return r.module; });
    S.modules.forEach(function (m) {
      if (m.type === 'core' || m.status !== 'ready' || known.indexOf(m.id) >= 0) return;
      rows.push({ id: 'mod-' + m.id, group: 'show', name: m.name, role: 'full', module: m.id, blurb: m.description });
    });
    return rows;
  }
  // The panel saved as an app (D151): the row of Setup > Save as an app, for everybody who is paired. The card and its
  // words are in webapp.js; without that file there is no row (the list drops the null).
  function appRow() {
    var w = window.mctlWebapp;
    if (!w) return null;
    return { id: 'app', group: 'box', name: 'Save as an app', role: 'view',
      fact: function () { return w.here().app ? 'This is the app' : 'Home screen, Dock or taskbar'; },
      blurb: 'Put this panel on the home screen of a phone or tablet, or on the Dock or taskbar of a computer, so it opens like an app with its own icon. The steps are for the device you are holding.',
      body: function () { return [w.card({ h: h })]; } };
  }
  function rowShown(row) {
    if (row.id === 'access' && S.device && S.device.remote) return false;      // codes are refused through the support connection, whatever the role
    if (row.id === 'ndisc' && S.device && S.device.remote) return false;       // a listener on the network is opened by the Owner in the room (D85)
    if (row.id === 'nodes' && S.device && S.device.remote) return false;       // the node refuses the list over remote support (D127)
    if (!can(row.role) && !(row.id === 'support' && S.device && S.device.remote)) return false;
    if (!row.module) return true;
    var m = mod(row.module);
    if (!m || m.status !== 'ready' || !m.supported) return false;
    return can('full') || m.enabled;        // nobody gets a row they cannot use
  }
  // The colour bars one puts up while lining a projector up, on the screen where that is done (D72).
  function testCard() {
    return h('div', { class: 'card', id: 'testcard' }, h('div', { class: 'k sent', text: 'Test pattern (colour bars in place of what plays, to line the projector up)' }),
      h('div', { class: 'row' }, testPattern()));
  }
  function rowFetchable(row) { return !!row.url && can(row.urlRole || 'view') && (!row.module || moduleOn(row.module)); }

  // -- what each row says about itself --
  function schedWhat(e) {
    if (e.action === 'scene') return 'Scene ' + (window.mctlRoom ? window.mctlRoom.sceneName(e.scene) : e.scene);
    return e.action === 'play' ? 'Play ' + e.file : e.action === 'preset' ? 'Old start script ' + e.preset :
      ({ stop: 'Stop playing', blackout: 'Screen to black', show: 'Screen back on', projector_on: 'Projectors on', projector_off: 'Projectors off', vibes: 'Start Vibes' })[e.action] || e.action;
  }
  // The next entry by the box's own clock (days count from Monday): { off: days from today, e: the entry }, or null.
  function schedNextEntry(d) {
    var m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+)/.exec(d.now || '');
    if (!m) return null;
    var today = (new Date(+m[1], +m[2] - 1, +m[3]).getDay() + 6) % 7, nowMin = +m[4] * 60 + +m[5], best = null;
    d.entries.forEach(function (e) {
      var t = /^(\d+):(\d+)$/.exec(e.time || '');
      if (!t) return;
      var at = +t[1] * 60 + +t[2];
      (e.days || []).forEach(function (day) {
        var off = (day - today + 7) % 7;
        if (off === 0 && at <= nowMin) off = 7;
        if (!best || off * 1440 + at < best.key) best = { key: off * 1440 + at, off: off, day: DAYS[(today + off) % 7], e: e };
      });
    });
    return best;
  }
  function schedNext(d) {
    var best = schedNextEntry(d);
    return best ? (best.off === 0 ? '' : best.day + ' ') + best.e.time + ' ' + schedWhat(best.e) : '';
  }
  // A storage line of Health ("Storage: 1.4 GB free on the media disk (5 percent): running low. ..."), its words
  // without the leading "Storage: ", for a place that names it Storage already.
  function storageLine(x) { return { state: x.state, text: String(x.text || '').replace(/^Storage: /, '') }; }
  var SYS_STATE = {
    https: httpsState,
    health: function (d) {
      var host = /^https?:\/\/([^.\/:]+)\.local/.exec((d.addresses || [])[0] || ''), name = host ? host[1] : 'This node';
      var lines = [['Power', d.power], ['Temperature', d.temperature], ['Player', d.player]];
      (d.helpers || []).forEach(function (x) { if (!x.running && x.name !== 'nxlx-netd') lines.push([x.label, { state: 'bad', text: 'Not running' }]); });
      (d.projectors || []).forEach(function (x) { lines.push(['Projector ' + x.name, x]); });
      (d.storage || []).forEach(function (x) { lines.push(['Storage', storageLine(x)]); });      // free space on each disk (mctl/health.py)
      if (d.osc_open) lines.push(['OSC', { state: 'warn', text: 'open, anyone on this network can control the node' }]);    // D83
      var worst = lines.filter(function (l) { return l[1] && l[1].state === 'bad'; })[0] || lines.filter(function (l) { return l[1] && l[1].state === 'warn'; })[0];
      if (!worst) return st(null, name + ' · all well');
      return st(worst[1].state === 'bad' ? 'problem' : 'check', worst[0] + ': ' + worst[1].text);
    },
    projectors: function (d) {
      var ps = d.projectors, n = ps.length;
      if (!n) return st('setup', 'No projectors added yet');
      var silent = ps.filter(function (p) { return p.status && p.status.ok === false; });
      if (silent.length) return st('problem', silent[0].name + ' does not answer');
      var warned = ps.filter(function (p) { var w = (p.status || {}).warnings || {}; return Object.keys(w).some(function (k) { return w[k] === 'error' || w[k] === 'warning'; }); });
      if (warned.length) return st('problem', warned[0].name + ' has a warning');
      var lit = ps.filter(function (p) { return /^(on|warming)/.test((p.status || {}).power || ''); });
      if (lit.length) return st('active', lit.length + ' of ' + n + ' on');
      var answered = ps.filter(function (p) { return p.status && p.status.ok; });
      return st('ready', answered.length === n ? plural(n, 'projector') + ', none on' : 'Checking...');
    },
    room: function (d) {
      if (d.job && d.job.running) return st('active', 'Working: ' + d.job.name);
      if (!d.groups.length && !d.scenes.length) return st('setup', 'No groups or scenes yet');
      return st('ready', plural(d.groups.length, 'group') + ', ' + plural(d.scenes.length, 'scene'));
    },
    schedule: function (d) {
      if (!d.enabled) return st('off', d.entries.length ? plural(d.entries.length, 'entry', 'entries') + ' saved, not running' : '');
      if (!d.entries.length) return st('setup', 'No entries yet');
      var failed = d.entries.filter(function (e) { return d.last && d.last[e.id] && d.last[e.id].ok === false; });
      if (failed.length) return st('problem', 'Last run failed: ' + (failed[0].label || schedWhat(failed[0])));
      var next = schedNext(d);
      return st('ready', next ? 'Next: ' + next : plural(d.entries.length, 'entry', 'entries'));
    },
    vibes: function (d) {
      var nice = window.mctlShaders ? window.mctlShaders.nice : String;
      if (d.error) return st('problem', 'A shader was refused: ' + nice(d.error.id));
      if (d.vibes && d.vibes.running) return st('active', 'Vibes is playing' + (d.playing ? ': ' + nice(d.playing.name) : ''));
      if (d.playing) return st('active', 'One shader is playing: ' + nice(d.playing.name));
      var n = (d.shaders || []).filter(function (s) { return s.vibes && !s.error; }).length;
      return n ? st('ready', plural(n, 'shader') + ' in the rotation') : st('setup', 'No shader is in the rotation');
    },
    access: function (d) {
      var guests = d.codes.filter(function (c) { return c.role === 'view'; }).length, operators = d.codes.length - guests;
      if (!can('full')) return st(null, guests ? 'A guest code is active' : 'No guest code');
      return st(null, [plural(S.devices.length, 'device'), guests ? plural(guests, 'guest code') : '', operators ? plural(operators, 'operator code') : ''].filter(Boolean).join(', '));
    },
    sound: function (d) {
      var words = d.device === 'auto' ? d.automatic_label : d.device_label;     // plain names (D154); none from an older node
      if (words === undefined) {
        var name = d.device === 'auto' ? d.automatic_is : d.device, dev = (d.devices || []).filter(function (x) { return x.name === name; })[0];
        words = dev && dev.description;
      }
      return st(null, (d.device === 'auto' ? 'Automatic' : 'Fixed') + (words ? ': ' + words : ''));
    },
    autostart: function (d) {
      var c = d.config;
      if (c.mode === 'off') return st('off', 'The node waits for you at power-up');
      if (d.last && d.last.ok === false) return st('problem', 'Last run failed: ' + d.last.message);
      return st('ready', ({ file: 'Plays ' + c.file, all: 'Plays every clip', slideshow: 'Shows the pictures', pad: 'Plays a pad', usb: 'Plays a USB drive',
        preset: 'Runs ' + c.preset, vibes: 'Starts Vibes' })[c.mode] || c.mode);
    },
    streams: function (d) {
      var pl = (S.status && S.status.player) || {};
      if (!d.streams.length) return st('setup', 'No streams saved yet');
      if (pl.stream) return st('active', 'Playing: ' + pl.stream);
      return st('ready', d.streams.length + ' saved');
    },
    ndisc: function (d) {
      if (d.setup === false) return st('setup', 'Not set up on this node');
      if (!d.supervisor) return st('problem', 'Its service is not running');
      if (!d.installed) return st('setup', 'NDI\'s program is not on this node yet');
      if (d.state === 'running' && d.listening) return st('active', 'Listening on ' + d.listening.address + ':' + d.listening.port);
      if (d.state === 'failed') return st('problem', 'It stopped and is being started again');
      if (!d.bind) return st('check', 'No address on that network now');
      return st('check', 'Starting');
    },
    soundin: function (d) {
      var hlp = d.helper || {};
      if (!hlp.running) return st('problem', 'The sound service is not running');
      if (!d.config.on) return st('off', '');
      if (!d.config.device) return st('setup', 'No capture device chosen');
      if (!d.plugged) return st('problem', d.config.device + ' is not plugged in');
      if (hlp.state === 'capturing') return st('active', 'Listening' + (d.levels && d.levels.capturing ? ': ' + Math.round(d.levels.db) + ' dB' : ''));
      return st('problem', ndiSentence(hlp.why || 'Not listening'));
    },
    render: function (d) {
      if (!d.nodes.length) return st('setup', 'No render nodes yet');
      var on = d.nodes.filter(function (n) { return n.showing; })[0];
      if (on) return st('active', 'Showing ' + on.name);
      var bad = d.nodes.filter(function (n) { return n.error; })[0];
      if (bad) return st('problem', bad.name + ': ' + bad.error);
      if (d.back && d.back.ago < 600) return st('check', 'Went back from ' + d.back.node + ': ' + d.back.why);
      return st('ready', plural(d.nodes.length, 'node'));
    },
    ndi: function (d) {
      var p = d.playing;
      if (d.setup === false) return st('setup', 'NDI is not set up on this node');
      if (!d.helper) return st('problem', 'The NDI helper is not running');
      if (!d.runtime.present) return st('setup', 'The NDI runtime is not on this node yet');
      if (d.runtime.problem) return st('problem', ndiSentence(d.runtime.problem));
      if (d.ended) return st('problem', d.ended.name + ' stopped: ' + ndiSentence(d.ended.message));
      if (p && p.state === 'waiting') return st('check', 'Waiting for ' + p.name);
      if (p) return st('active', 'Showing: ' + p.name);
      return st('ready', d.sources.length ? plural(d.sources.length, 'source') + ' found' : 'No sources found yet');
    },
    graphics: function (d) {
      if (!d.available) return st('problem', 'The picture helper is not running');
      var bad = d.items.filter(function (i) { return i.status && i.status.state === 'error'; })[0];
      if (bad && bad.on) return st('problem', bad.name + ': ' + bad.status.message);
      var shown = d.on ? d.items.filter(function (i) { return i.on && i.status && i.status.state !== 'error'; }).length : 0;
      if (shown) return st('active', plural(shown, 'graphic') + ' on the screen');
      if (!d.items.length) return st('setup', 'No graphics yet');
      return st('ready', plural(d.items.length, 'graphic') + ', none on the screen');
    },
    mapping: function (d) {
      var state = (d.status || {}).state;
      if (state === 'error') return st('problem', d.status.message || 'The mapping could not be shown');
      if (!d.surfaces.length) return st('setup', 'No surfaces yet');
      if (d.edit && d.edit.on) return st('active', 'Being placed, with outlines on the display');
      if (d.on || state === 'building') return st('active', state === 'building' ? 'Being worked out' : 'On the screen');
      return st('ready', plural(d.surfaces.length, 'surface') + ', not on the screen');
    },
    sync: function (d) {
      var c = d.config;
      if (d.error) return st('problem', d.error);
      if (c.role === 'off') return st('setup', 'Not chosen yet: lead or follow');
      if (c.role === 'server') return st('active', 'Leads group "' + c.group + '"');
      return d.server ? st('active', 'Following ' + d.server) : st('problem', 'Listening for the node that leads');
    },
    midi: function (d) {
      if (!d.enabled) return st('off', '');
      if (!d.devices.length) return st('setup', 'No controller plugged in');
      var deaf = d.devices.filter(function (x) { return !x.connected; });
      if (deaf.length) return st('problem', deaf[0].name + ' is not reading');
      return st('ready', plural(d.devices.length, 'controller') + ': ' + d.devices.map(function (x) { return x.name; }).join(', '));
    },
    dmx: function (d, before) {
      if (!d.enabled) return st('off', '');
      if (d.error) return st('problem', d.error);
      if (before && before.enabled && d.received > before.received) return st('active', 'Frames arriving');
      return st('ready', d.received ? 'Listening, ' + plural(d.received, 'frame') + ' so far' : 'Listening, nothing received yet');
    },
    osc: function (d) {
      if (!d.enabled) return st('off', '');
      if (d.error) return st('problem', d.error);
      if (d.open) return st('check', 'Open: anyone on this network can control the node');     // D83: on, with every lock off
      return st('ready', d.listening ? 'Listening on UDP ' + d.port : 'Starting');
    },
    network: function (d) {
      if (!d.helper) return st('problem', 'The network helper is not running');
      if (d.reverting) return st('problem', 'Going back to the previous network');
      if (d.pending) return st('active', 'A change is waiting for your confirmation');
      var addr = [];
      d.interfaces.forEach(function (i) { if (i.kind === 'wired') addr = addr.concat(i.addresses || []); });
      var ports = (d.wifi && d.wifi.ports) || {}, air = Object.keys(ports).filter(function (k) { return ports[k] && ports[k].ssid; }).map(function (k) { return (ports[k].hotspot ? 'Own hotspot: ' : 'Wi-Fi: ') + ports[k].ssid; });
      return st('ready', air.concat(addr.length ? ['wired: ' + addr.join(', ')] : []).join(', ') || 'No wired address');
    },
    screen: function (d) {
      if (d.pending) return st('active', 'A mode is being tried: keep it or it goes back');
      var now = screenWords(d.used) + (d.saved === 'auto' ? ' (Automatic)' : ' (chosen)');
      if (d.why) return st('check', now + '. ' + d.why);
      return st(d.used ? 'ready' : null, now);
    },
    updates: function (d) { return st(null, 'Version ' + d.version); },
    support: function (d) {
      var c = d.config;
      if (!c) return d.active ? st('active', 'Session open, ' + mins(d.seconds_left) + ' left') : st(null, 'No session');
      if (!c.allowed) return st('off', 'Not allowed');
      if (d.available === false) return st('problem', 'Not available on this node');
      if (d.active) return st('active', 'Session open, ' + mins(d.seconds_left) + ' left');
      // D84: a session that is over, in which support saw or made the OSC key (any of them: a later session hides nothing)
      if ((d.log || []).some(function (e) { return e.ended && e.osc_key; })) return st('check', 'Support knows the OSC key: make a new one');
      return d.configured ? st('ready', 'Allowed, no session open') : st('setup', 'Allowed, but the support server is not filled in');
    },
    about: function (d) {
      var sys = (S.status && S.status.system) || {};
      return st(null, [d.board, typeof sys.temp_c === 'number' ? Math.round(sys.temp_c) + '°C' : '', d.disk ? gb(d.disk.free) + ' free' : ''].filter(Boolean).join(' · '));
    }
  };
  function sysState(row) {
    var m = row.module ? mod(row.module) : null;
    if (row.module && !(m && m.enabled)) return st('off', '');
    if (!row.url) return row.module ? st('ready', 'On') : st(null, row.fact ? row.fact() : '');
    var d = S.sysData[row.id];
    if (!d) return st(null, '');              // not asked yet, or not for this device to ask
    try { return SYS_STATE[row.id](d.now, d.before); } catch (e) { return st(null, ''); }   // an answer in a shape not foreseen: say nothing, never break the screen
  }
  function showState(chip, text, state, words) {
    chip.className = 'chip' + (state.chip ? ' chip-' + state.chip : '');
    chip.textContent = state.chip ? CHIPS[state.chip] : '';
    chip.hidden = !state.chip;
    text.textContent = words === undefined ? state.text : words;
  }
  function patchRow(row) {
    var el = document.getElementById('nav-' + row.id);
    if (el) showState(el.querySelector('.chip'), el.querySelector('.navstate'), sysState(row));
  }
  function keepAnswer(row, r) {
    if (r.ok) S.sysData[row.id] = { now: r.data, before: (S.sysData[row.id] || {}).now };
    else delete S.sysData[row.id];
  }
  // Asked once when the index opens and again on each return to it; an answer only repaints its own row.
  // The index is also built beside an open page (D72), where a narrow panel does not show it: then nothing is asked,
  // and it is looked at again with the next turn of its clock.
  var indexTimer = null;
  function indexShown() { var el = document.getElementById('nav-health'); return !!el && el.getClientRects().length > 0; }
  function loadSysStates() {
    var asked = {};
    sysRows().filter(rowShown).forEach(function (row) {
      if (!rowFetchable(row)) { delete S.sysData[row.id]; return patchRow(row); }
      (asked[row.url] = asked[row.url] || api('GET', row.url)).then(function (r) { keepAnswer(row, r); patchRow(row); });
    });
  }
  function indexHealth() {        // Health keeps its own poll while the index is open
    clearTimeout(indexTimer);
    if (!document.getElementById('nav-health')) return;
    if (!indexShown()) { indexTimer = setTimeout(indexHealth, 5000); return; }
    if (!S.sysFresh) { S.sysFresh = true; loadSysStates(); }
    api('GET', '/api/health').then(function (r) {
      if (!document.getElementById('nav-health')) return;
      var row = { id: 'health', url: '/api/health' };
      keepAnswer(row, r); patchRow(row);
      clearTimeout(indexTimer);
      indexTimer = setTimeout(indexHealth, 5000);
    });
  }
  // The open page's own state line: read when the page is drawn and after each change made on it.
  function pageState() {
    var line = document.getElementById('sysstate');
    var id = pageId(), row = id && sysRows().filter(function (r) { return r.id === id; })[0];
    if (!line || !row || !row.url) return;
    function show() {
      var state = sysState(row);
      patchRow(row);                  // its row of the index, where that stands beside the page
      line.hidden = !state.chip || pageSwitch.on !== true;    // a page that is off already says Off
      showState(line.querySelector('.chip'), line.querySelector('.hint'), state, state.text.replace(/ inside$/, ' below'));
    }
    if (!rowFetchable(row)) { delete S.sysData[row.id]; return show(); }
    api('GET', row.url).then(function (r) {
      if (!line.isConnected) return;
      keepAnswer(row, r);
      // The switch is drawn from the last answer. If this one says otherwise (it was not read yet, or it was changed
      // from another phone), the page is drawn again, once: the next answer then agrees with what is drawn.
      if (pageSwitch.steps && pageOn(pageSwitch.steps) !== pageSwitch.on) return redrawSystem();
      var wait = document.getElementById('syschecking');
      if (wait && !r.ok) wait.textContent = 'Could not read its state: ' + (r.data.error || 'no answer') + '.';
      show();
    });
  }
  function pageStateSoon() {
    if (!pageId() || !document.getElementById('sysstate')) return;
    clearTimeout(pageStateTimer);
    pageStateTimer = setTimeout(pageState, 500);
  }

  // -- moving between the index and a page --
  // The page that is on the screen: the open page of Setup, or the page that is a column of the area that is built
  // (Shaders and Vibes in Play, Sound in Shape). There is never more than one in a build.
  var PAGE_IN = { play: 'vibes', shape: 'sound' };
  function pageId() { return S.tab === 'system' ? S.sys : (document.getElementById('syspage') && PAGE_IN[S.tab]) || null; }
  function indexAt() { var el = app.querySelector('.deskcol.ix'); return el ? el.scrollTop : 0; }
  function indexKeep(at) {         // the index beside a page scrolls by itself: it stays where it was, and the open page's row is brought into it
    var el = app.querySelector('.deskcol.ix'), cur = el && el.querySelector('[aria-current="page"]');
    if (!el) return;
    el.scrollTop = at;
    if (!cur || !el.clientHeight) return;
    var top = cur.offsetTop - el.offsetTop, bottom = top + cur.offsetHeight;
    if (top < el.scrollTop) el.scrollTop = Math.max(0, top - 8);
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight + 8;
  }
  function redrawSystem() {         // only the screen is rebuilt, and the menus marked anew: the strip and the rest stay as they are
    var old = app.querySelector('main.ws > .desk');
    // a module was just switched: a screen comes into the menu or leaves it, so everything is drawn
    if (!old || !S.device || S.tab !== 'system' || menuKey() !== S.menu) return render();
    var focus = document.activeElement && document.activeElement.id, at = indexAt();
    markArea();
    stopTimers();
    keepNetForm();
    keepSyncForm();
    old.parentNode.replaceChild(system(), old);
    indexKeep(at);
    redrawChrome(focus);
  }
  // from: where the page is opened from: 'index' (a row of the Setup index), or the build another area's link is on
  // (Back then returns there). replace: the page takes the place of the one that is open, so Back does not stop at
  // it; that is also how one page of Setup follows another from the index beside it.
  function openSys(id, from, replace) {
    S.landing = false;
    var home = HOMES[id] && screenList().filter(function (x) { return x.key === HOMES[id]; })[0];
    if (home && home.part && home.tab === S.tab && from !== 'index') return go(home.key);     // a column of the build that is on the page
    var other = S.tab !== 'system';
    if (from === 'index') { replace = replace || !!S.sys; S.sysFrom = HOMES[id] ? 'index' : null; }
    else S.sysFrom = (other && from) || null;
    S.tab = 'system'; S.sys = id; S.msg = '';
    if (replace && history.state && history.state.sys) history.replaceState({ sys: id }, '');
    else history.pushState({ sys: id }, '');
    settle();
    if (other || S.tab !== 'system') render(); else redrawSystem();     // from or to another area everything changes
    window.scrollTo(0, 0);
    focusScreen();
  }
  // The row or the button that was pressed is gone with the screen it was on: the new screen takes the cursor, so
  // the keyboard goes on from its top and not from the top of the document.
  function focusScreen() {
    var main = document.getElementById('wsmain');
    if (main && (!document.activeElement || document.activeElement === document.body)) main.focus({ preventScroll: true });
  }
  function leaveSysPage() {          // back at the index, or at the area the page was opened from
    if (S.sysFrom === 'index') S.tab = 'system'; else if (S.sysFrom) S.tab = S.sysFrom;
    S.sys = null; S.msg = ''; S.sysFresh = false; S.sysFrom = null;
  }
  function sysBack() {
    if (history.state && history.state.sys) return history.back();     // the popstate listener draws what is behind
    leaveSysPage();
    render();
    window.scrollTo(0, 0);
    focusScreen();
  }
  // A screen that is a page for those who may use the page, and its cards alone for the others (Shape > Mapping for
  // a presenter, Shape > Sound for a guest). part: the page is a column of an area's build (pagePart()).
  function pageOf(row, part) {
    if (row && rowShown(row)) return sysPage(row.id, row.name, row.blurb, row, part);
    if (row && row.plain && (!row.module || moduleOn(row.module))) {
      pageSwitch = { steps: null, on: true };
      return h('div', { class: 'screen plainpage', id: 'plainpage', 'data-page': row.id }, h('div', { class: 'grid2' }, row.plain()));
    }
    return null;
  }
  function pagePart(id) { return pageOf(sysRows().filter(function (r) { return r.id === id; })[0], true) || h('div', { class: 'screen' }); }
  // Setup (D72): the index, or a page; and beside a page of Setup its index, which the stylesheet shows as a column
  // at the left where there is room (one press from page to page) and leaves out where there is not (Back leads to
  // the index, as before). A page that is a screen of Shape (Mapping) has the whole width.
  function system() {
    var row = S.sys && sysRows().filter(function (r) { return r.id === S.sys; })[0], page = pageOf(row);
    if (!page) {
      S.sys = null;
      return h('div', { class: 'desk', id: 'wsdesk', 'data-area': 'setup', 'data-cols': 1 }, h('section', { class: 'deskcol cur', 'data-col': 'index', role: 'region', 'aria-label': 'Setup index', tabindex: -1 }, sysIndex()));
    }
    var beside = screenKey().split('/')[0] === 'setup';
    return h('div', { class: 'desk' + (beside ? ' setupdesk' : ''), id: 'wsdesk', 'data-area': beside ? 'setup' : 'shape', 'data-cols': 1 },
      beside ? h('nav', { class: 'deskcol ix', 'data-col': 'index', 'aria-label': 'Pages of Setup' }, sysIndex(true)) : null,
      h('section', { class: 'deskcol cur', 'data-col': S.sys, role: 'region', 'aria-label': row.name, tabindex: -1 }, page));
  }
  function sysIndex(beside) {
    var rows = sysRows().filter(rowShown);
    function nav(row) {
      var state = sysState(row), open = !!beside && row.id === S.sys;
      return h('button', { class: 'navrow' + (open ? ' on' : ''), id: 'nav-' + row.id, 'aria-current': open ? 'page' : false, onclick: function () { openSys(row.id, 'index'); } },
        h('span', { class: 'navname', text: row.name }),
        h('span', { class: 'chip' + (state.chip ? ' chip-' + state.chip : ''), hidden: !state.chip, text: state.chip ? CHIPS[state.chip] : '' }),
        h('span', { class: 'navstate', text: state.text }));
    }
    function group(id, title) {
      var mine = rows.filter(function (r) { return r.group === id; });
      return mine.length ? h('div', { class: 'card navgroup', id: 'group-' + id }, title ? h('h2', { class: 'navhead', text: title }) : null, mine.map(nav)) : null;
    }
    function fold(id, title, list) {      // modules that cannot be switched: named and described, no switches
      return list.length ? h('details', { class: 'card fold', id: id }, h('summary', { text: title + ' (' + list.length + ')' }),
        h('div', { class: 'list' }, list.map(function (m) {
          return h('div', { class: 'item' }, h('span', {}, m.name, h('br'), h('span', { class: 'hint', text: m.description })));
        }))) : null;
    }
    var optional = can('full') ? S.modules.filter(function (m) { return m.type !== 'core'; }) : [];
    setTimeout(function () { if (!S.sysFresh && indexShown()) { S.sysFresh = true; loadSysStates(); } }, 0);
    clearTimeout(indexTimer);
    indexTimer = setTimeout(indexHealth, 5000);
    return h('div', { class: 'screen', id: 'sysindex' },
      group('top', ''),
      SYS_GROUPS.map(function (g) { return group(g[0], g[1]); }),
      fold('notbuilt', 'Not built yet', optional.filter(function (m) { return m.status === 'planned'; })),
      fold('notonboard', 'Not on this board', optional.filter(function (m) { return m.status === 'ready' && !m.supported; })),
      newPanelCard());
  }
  // The new panel (D155, D178): a second page of this node (next.html). The node's address opens it by default, on
  // every node but a Pi 3, whose default is this panel. The choice is this browser's own (localStorage "mctl.panel"),
  // so no node and no other device is moved by it: "classic" (the new panel's "Classic panel", /#classic), "next"
  // (this card), nothing for the node's default. Any other value counts as nothing.
  var PANEL_KEY = 'mctl.panel';
  function panelChoice() {
    var v = null;
    try { v = localStorage.getItem(PANEL_KEY); } catch (e) { v = null; }
    return v === 'classic' || v === 'next' ? v : null;
  }
  function newPanelCard() {
    var pi3 = !!(S.status && S.status.system && S.status.system.board === 'pi3');
    return h('div', { class: 'card', id: 'newpanelcard' }, h('h2', { text: 'New panel' }),
      h('div', { class: 'hint', text: (pi3 ? 'The new panel is not yet made for a Pi 3, so this node opens the classic panel.'
        : S.visit ? 'This node opens the new panel by default.' : 'This node opens the new panel by default; this browser chose the classic panel.') +
        ' New panel opens it in this browser every time; its Setup has Classic panel to come back here.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'newpanel', text: 'New panel', onclick: function () {
        try { localStorage.setItem(PANEL_KEY, 'next'); } catch (e) { /* storage blocked: opened for this visit only */ }
        location.assign('/next.html');
      } })));
  }
  // Does this browser get the new panel, and does this node have it? Resolves true when the page is on its way
  // there. Asked once, when the panel starts and before anything of this panel is drawn, on a paired device and on
  // one that is not paired (the new panel has its own Connect screen, D174; `hash` carries a scanned code there).
  // `board` is the node's (the status's system.board, or hello's): with no choice kept, a Pi 3 stays here. A node
  // whose release has no such page (one put back to an older release) answers 404, and the classic panel opens.
  function nextPanelWanted(hash, board) {
    var choice = panelChoice();
    var want = choice === 'next' || (!choice && board !== 'pi3');
    if (!want) return Promise.resolve(false);
    // (the question has 2.5 seconds: a request that hangs must not leave this panel undrawn)
    var late = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 2500); });
    var asked = fetch('/next.html', { method: 'HEAD', credentials: 'same-origin' }).then(function (r) { return r; }, function () { return null; });
    return Promise.race([asked, late]).then(function (r) {
      if (!r || !r.ok) return false;
      location.replace('/next.html' + (hash || ''));
      return true;
    });
  }

  // -- the page shell --
  // A page has ONE switch. It is a list of steps, each { isOn(), set(value, control) -> the API's answer }: the module,
  // then, where a feature has its own "enabled" flag (DMX, MIDI, the schedule; OSC and Remote support have only the
  // flag), that flag. The switch shows On only when every step is on. Switching on runs the steps in order; switching
  // off switches the module off (or, with offInner, only the flag). A switch sends its own flag and nothing else:
  // fields being edited on the page are not saved by it.
  var pageSwitch = { steps: null, on: true };       // what the open page's switch was drawn from
  function moduleStep(id) {
    return { isOn: function () { return moduleOn(id); },
      set: function (value) { return api('POST', '/api/modules/' + id, { enabled: value }).then(function (r) { if (r.ok) S.modules = r.data.modules; return r; }); } };
  }
  // A feature's own flag. What it is now comes from the row's last GET answer (null: not read yet); its POST answers
  // in the same shape, so the answer is kept as the row's state.
  function flagStep(rowId, url, read, body, postUrl) {
    return { inner: true,
      isOn: function () { var d = S.sysData[rowId]; return d ? !!read(d.now) : null; },
      set: function (value) { return api('POST', postUrl || url, body(value)).then(function (r) { if (r.ok) keepAnswer({ id: rowId }, r); return r; }); } };
  }
  // OSC's own switch (D83): the first time it is switched on, the box puts the paired-device lock on with it, and
  // what that asks of the owner is said at that moment, wherever the switch was pressed.
  function oscStep() {
    var step = flagStep('osc', '/api/osc', function (d) { return d.enabled; }, function (v) { return { enabled: v }; });
    var plain = step.set;
    step.set = function (value) {
      return plain(value).then(function (r) {
        if (value && r.ok && r.data.paired_default) say('OSC is on, with the lock "A sender must be a paired device": open the panel on the tablet and pair it once, and again if its address changes.');
        return r;
      });
    };
    return step;
  }
  // The schedule is saved whole (the entries go with the flag), so the saved entries are read just before each
  // change and sent back as they are. Saved entries start running as soon as it is on, so that is asked first.
  function scheduleStep() {
    var step = flagStep('schedule', '/api/schedule', function (d) { return d.enabled; });
    step.set = function (value, control) {
      return api('GET', '/api/schedule').then(function (g) {
        if (!g.ok) return g;
        function post(flag) {
          return api('POST', '/api/schedule', { enabled: flag, entries: g.data.entries }).then(function (r) { if (r.ok) keepAnswer({ id: 'schedule' }, r); return r; });
        }
        var n = g.data.entries.length;
        if (!value || !n || !control || !control.isConnected) return post(value);
        return new Promise(function (resolve) {
          confirmRow('Switch the schedule on? ' + (n === 1 ? '1 entry' : n + ' entries') + ' will start running at ' + (n === 1 ? 'its time.' : 'their times.'),
            'Switch on', 'Not yet', function () { resolve(post(true)); }, control, function () {
              // "Not yet". A box whose module was off with the schedule left on is running from the moment the
              // module came on: put the flag off, so the answer is honoured.
              resolve((g.data.enabled ? post(false) : Promise.resolve(g)).then(function () { return { ok: true, cancelled: true, data: {} }; }));
            });
        });
      });
    };
    return step;
  }
  function pageOn(steps) {       // true, false, or null while a feature's own flag has not been read yet
    for (var i = 0; i < steps.length; i++) { var v = steps[i].isOn(); if (v !== true) return v; }
    return true;
  }
  function runSwitch(steps, on, offInner, control) {
    if (!on) return (offInner ? steps[steps.length - 1] : steps[0]).set(false, control);
    // The module is skipped when it is already on (a box in the mixed state gets only the feature's own call); the
    // feature's flag is always sent, because what the panel last read may be old.
    return steps.reduce(function (before, step) {
      return before.then(function (r) { return !r.ok || r.cancelled || !step.inner && step.isOn() ? r : step.set(true, control); });
    }, Promise.resolve({ ok: true, data: {} }));
  }
  // Replaces the tapped control's row with a question, a danger button and a plain one; "no", or 8 seconds, puts it
  // back (and calls onNo, when the caller is waiting for an answer).
  // A question to delete or remove something (its yes is Delete or Remove...) waits longer (DELETE_WAIT). When it
  // closes by itself nothing is deleted, and a line where the row is says so for a few seconds. One question is
  // open at a time: a new one answers the open one No first, so no older question stays without its timeout.
  var DELETE_WAIT = 20000, confirmOpen = null;
  function confirmRow(question, yesText, noText, onYes, control, onNo, ms) {      // ms: how long the question waits (8 s; a delete 20 s)
    if (confirmOpen) confirmOpen();
    var row = control.closest('.row') || control.parentNode;
    var deleting = /^(Delete|Remove)\b/.test(yesText);
    var wait = ms || (deleting ? DELETE_WAIT : 8000);
    clearTimeout(confirmTimer);
    var box = h('div', { class: 'confirm', id: 'confirmrow', role: 'alert' }, h('span', { text: question }));
    function revert() { clearTimeout(confirmTimer); confirmOpen = null; if (box.parentNode) box.parentNode.removeChild(box); row.hidden = false; }
    function no() { revert(); if (onNo) onNo(); }
    box.appendChild(h('div', { class: 'row' },
      h('button', { class: 'btn danger grow', id: 'confirmyes', text: yesText, onclick: function () { revert(); onYes(); } }),
      h('button', { class: 'btn grow', id: 'confirmno', text: noText, onclick: no })));
    row.hidden = true;
    row.parentNode.insertBefore(box, row.nextSibling);
    confirmOpen = no;
    confirmTimer = setTimeout(function () {
      var shown = box.isConnected;           // (a question a redraw took away says nothing)
      no();
      if (!deleting || !shown || !row.parentNode) return;
      var note = h('div', { class: 'hint confirmgone', id: 'confirmgone', role: 'status',
        text: 'Nothing was ' + (/^Delete/.test(yesText) ? 'deleted' : 'removed') + ': the question closed after ' + Math.round(wait / 1000) + ' seconds.' });
      var old = document.getElementById('confirmgone');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      row.parentNode.insertBefore(note, row.nextSibling);
      setTimeout(function () { if (note.parentNode) note.parentNode.removeChild(note); }, 8000);
    }, wait);
  }
  // A card that redraws by itself waits while a question is open in it, so the question is not wiped.
  function asking(el) { return !!(el && el.querySelector('#confirmrow')); }
  // Log out (D77), for every role: the question in place, then the box forgets this device's token and answers
  // with the cookie expired, and the page goes back to the pairing screen. A support login's token is forgotten
  // the same way; its session goes on. A token the owner removed meanwhile gets the same answer, so the page ends
  // up logged out either way.
  function logOutHere(control, question) {
    confirmRow(question, 'Log out', 'Stay', function () {
      api('POST', '/api/logout', {}).then(function (r) {
        if (!r.ok) return say(r.data.error || 'Could not log out.', true);
        S.device = null; S.devices = []; S.token = null; S.landing = true;
        render();
      });
    }, control);
  }
  // A card that is rebuilt whole must not take the cursor from the person using it. rebuild() runs in between; the
  // control that had the cursor is found again by its id and gets the cursor back. (An answer from the box can
  // arrive while a name is being typed: without this the keyboard closed, and the letters typed after it went
  // nowhere.) A field also gets back what was typed into it and the place in it, but only while it is still the
  // same field: the rebuilt one must have been given the same content by the card as the old one was (its
  // defaultValue, or for a list the option marked as chosen). When that differs, the box has something else to say
  // there (another surface was chosen, the name was changed elsewhere) and the old text would be a lie under a new
  // label. A field marked data-kept holds its text in the card itself and is never written to here.
  function builtWith(el) {
    if (el.tagName !== 'SELECT') return String(el.defaultValue);
    var chosen = Array.prototype.filter.call(el.options, function (o) { return o.defaultSelected; })[0] || el.options[0];
    return chosen ? chosen.value : '';
  }
  function keepCursor(container, rebuild) {
    // A question open in it (confirmRow) is never wiped by a redraw: the list is left as it is until the question is
    // answered or goes by itself, and the next redraw after that brings it up to date (Now's walls were rebuilt every
    // 5 s, so Not now slipped away under the finger, and the browser test's click on it failed, 2026-11-09)
    if (asking(container)) return;
    var a = document.activeElement, keep = null;
    if (a && a.id && container.contains(a)) {
      var field = /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'range';
      keep = { id: a.id, field: field, tag: a.tagName, value: field ? a.value : null, built: field ? builtWith(a) : null, from: null, to: null };
      try { if (field) { keep.from = a.selectionStart; keep.to = a.selectionEnd; } } catch (e) { /* a field with no place in it */ }
    }
    rebuild();
    var el = keep && document.getElementById(keep.id);
    if (!el || !container.contains(el) || el.disabled) return;
    var same = keep.field && el.tagName === keep.tag && !el.hasAttribute('data-kept') && builtWith(el) === keep.built;
    if (same && el.tagName === 'SELECT') {
      if (Array.prototype.some.call(el.options, function (o) { return o.value === keep.value; })) el.value = keep.value;
    } else if (same) el.value = keep.value;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    // the place in the text only where the text is the one it was a place in
    try { if (keep.field && typeof keep.from === 'number' && el.value === keep.value) el.setSelectionRange(keep.from, keep.to); } catch (e) { /* not a text field */ }
  }

  // -- the patterns every System page shares --
  // A visible label above a field and an optional hint below it. Hiding the wrapper hides all three.
  function labelled(label, input, hint) {
    return h('div', { class: 'fieldwrap', id: input.id ? input.id + 'wrap' : false },
      h('label', { class: 'field', for: input.id || false, text: label }), input, hint ? h('div', { class: 'hint', text: hint }) : null);
  }
  // One list row: a name, one state line, a red problem line when there is one, at most one primary action, and
  // "More", which opens the secondary actions in place (Remove last). Which row is open survives redraws.
  var moreOpen = null;
  function listRow(o) {
    var more = (o.more || []).filter(Boolean), open = more.length && moreOpen === o.key;
    var moreBtn = more.length ? h('button', { class: 'btn morebtn', 'aria-expanded': open ? 'true' : 'false', 'aria-label': 'More for ' + o.name, text: 'More',
      onclick: function () { moreOpen = open ? null : o.key; o.redraw(); } }) : null;
    return h('div', { class: 'item lrow' + (o.cls ? ' ' + o.cls : ''), 'data-id': o.data },
      h('div', { class: 'lhead' }, h('div', { class: 'lname', text: o.name }),
        o.sub ? h('div', { class: 'addr' + (o.subCls ? ' ' + o.subCls : ''), text: o.sub }) : null,
        !o.state ? null : typeof o.state === 'string' ? h('div', { class: 'state', text: o.state }) : o.state,
        o.problem ? h('div', { class: 'hint warn problem', text: o.problem }) : null,
        o.note ? h('div', { class: 'hint lnote', text: o.note }) : null),
      o.primary || moreBtn ? h('div', { class: 'row lacts' }, o.primary || null, moreBtn) : null,
      open ? h('div', { class: 'row wrap moreacts' }, more) : null,
      o.below || null);
  }
  // "+ Add a ...": the form opens in place, and is open by itself while the list is empty.
  var addOpen = {};
  function addBlock(key, what, empty, form, redraw) {
    if (empty || addOpen[key]) return form(empty ? null : function () { addOpen[key] = false; redraw(); });
    return h('div', { class: 'row' }, h('button', { class: 'btn grow addopen', id: key + 'open', text: '+ Add ' + what, onclick: function () { addOpen[key] = true; redraw(); } }));
  }
  // "Save changes": disabled until something changed, with "Not saved yet" while it has; the result of the save is
  // said under the button as well as in the page's message line.
  function saveBar(id, text, onSave, others) {
    var note = h('span', { class: 'hint notsaved', id: id + 'dirty', text: 'Not saved yet', hidden: true });
    var result = h('div', { class: 'msg inmsg', id: id + 'result', role: 'status' });
    var btn = h('button', { class: 'btn on pri', id: id, text: text || 'Save changes', disabled: true, onclick: function () { onSave(bar); } });
    var bar = { btn: btn, result: result, note: note, isDirty: false,
      el: h('div', { class: 'savebar' }, h('div', { class: 'row wrap' }, btn, others || null, note), result),
      dirty: function (v) { bar.isDirty = !!v; btn.disabled = !v; note.hidden = !v; if (v) bar.say(''); },
      say: function (t, isErr) { result.textContent = t || ''; result.className = 'msg inmsg' + (isErr ? ' err' : ''); if (t) say(t, isErr); } };
    return bar;
  }
  // A toggle is always the real switch, with a noun for its label and an optional hint.
  function toggle(id, label, on, set, hint) {
    var sw = h('button', { class: 'switch', id: id, role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label, onclick: function () {
      var v = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', v ? 'true' : 'false');
      if (set) set(v, sw);
    } });
    var el = h('div', { class: 'fieldwrap toggle' }, h('div', { class: 'rot between' }, h('span', { text: label }), sw), hint ? h('div', { class: 'hint', text: hint }) : null);
    el.sw = sw;
    el.isOn = function () { return sw.getAttribute('aria-checked') === 'true'; };
    return el;
  }
  // A choice that needs a feature that is switched off: said in place, with the switch itself (never "go to its page").
  function offNotice(id, rowId, name, redraw) {
    return h('div', { class: 'hint warn', id: id }, h('div', { text: name + ' is switched off, so this will do nothing.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn', id: id + 'on', text: 'Switch ' + name + ' on', onclick: function () {
        shaderCtx().switchFeature(rowId, true).then(function (r) {
          if (!r.ok) return say(r.data.error || 'Could not switch ' + name + ' on.', true);
          say(name + ' is switched on.');
          redraw();
        });
      } })));
  }
  function playingNow() { var pl = (S.status && S.status.player) || {}; return !!(pl.running && (pl.path || pl.vibes || pl.stream || pl.ndi)); }
  // A result said beside the control that caused it, as well as in the page's message line.
  function sayAt(el, text, isErr) {
    if (el) { el.textContent = isErr ? sentence(text) : (text || ''); el.className = 'msg inmsg' + (isErr ? ' err' : ''); }
    say(text, isErr);
  }
  function flipSwitch(opts, steps, on, control) {
    function go() {
      runSwitch(steps, on, opts.offInner, control).then(function (r) {
        S.sysFresh = false;                 // a first step may have gone through even when a later one did not
        if (r.cancelled) return redrawSystem();
        if (!r.ok) {                        // the switch stays (or goes back to) Off, with the reason on the page
          redrawSystem();
          return say(r.data.error || 'Could not switch it ' + (on ? 'on' : 'off') + '.', true);
        }
        say(on ? 'Switched on.' : (opts.offSaid && opts.offSaid()) || 'Switched off.');      // a page may say what the switch-off took with it
        redrawSystem();
      });
    }
    if (on || !opts.confirmOff) return go();
    opts.confirmOff(function (question) {
      if (!question) return go();
      if (control.isConnected && !document.getElementById('confirmrow')) confirmRow(question, 'Switch off', 'Keep it on', go, control);
    });
  }
  // part: the page is a column of an area's build (Shaders in Play, Sound in Shape): the first heading is the title
  // bar's then, and the page's own title is a second one.
  function sysPage(id, title, blurb, opts, part) {
    opts = opts || {};
    var full = can('full');
    var steps = (opts.module ? [moduleStep(opts.module)] : []).concat(opts.steps || []);
    if (!steps.length) steps = null;
    var on = steps ? pageOn(steps) : true;
    pageSwitch = { steps: steps, on: on };
    var head = h('div', { class: 'top syshead' }, h(part ? 'h2' : 'h1', { text: title }));
    if (steps && full && on !== null) {
      var sw = h('button', { class: 'switch', id: 'sysswitch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': title,
        onclick: function () { flipSwitch(opts, steps, !on, sw); } });
      head.appendChild(h('span', { class: 'row switchwrap' }, h('span', { class: 'switchlabel', id: 'sysswitchlabel', text: on ? 'On' : 'Off' }), sw));
    }
    var body = on === null ? h('div', { class: 'card' }, h('div', { class: 'hint', id: 'syschecking', text: 'Checking...' })) :
      on || opts.bodyWhenOff ? h('div', { class: 'grid2', id: 'sysbody' }, opts.body ? opts.body() : null) :
      h('div', { class: 'card', id: 'sysoff' }, h('div', { text: 'Off. Your settings are kept while it is off.' }),
        full ? h('div', { class: 'row' }, h('button', { class: 'btn on pri big grow', id: 'sysswitchon', text: 'Switch on ' + title, onclick: function (e) { flipSwitch(opts, steps, true, e.target); } })) : null);
    setTimeout(pageState, 0);
    // A card whose heading is only the page's name again (Health on Health, Projectors on Projectors) loses the
    // heading here: the page title says it just above. The card keeps it where it stands on another page.
    if (!part && body.id === 'sysbody') Array.prototype.forEach.call(body.querySelectorAll('.card > h2'), function (c) {
      if (c.textContent.trim().toLowerCase() === String(title).trim().toLowerCase()) c.classList.add('samename');
    });
    return h('div', { class: 'screen syspage', id: 'syspage', 'data-page': id },
      // Back: to the Setup index from a page of Setup, and to where the page was opened from. A page that is a
      // screen of another area (Shaders, Mapping, Sound) and was opened from the menu has nowhere to go back to.
      // (toindex: where the index stands beside the page, the stylesheet leaves this one out.)
      HOMES[id] && hasScreen(HOMES[id]) && !S.sysFrom ? null : h('div', { class: 'row backrow' + (S.sysFrom && S.sysFrom !== 'index' ? '' : ' toindex') },
        h('button', { class: 'btn back', id: 'sysback', text: 'Back to ' + (BACK_NAMES[S.sysFrom] || 'Setup'), onclick: sysBack })),
      head,
      h('p', { class: 'hint', id: 'sysblurb', text: blurb || '' }),
      h('div', { class: 'row', id: 'sysstate', hidden: true }, h('span', { class: 'chip' }), h('span', { class: 'hint' })),
      body);
  }
  // About and power: what the box is (versions, storage, screens, the clock), then restarting it. Each power action
  // asks first, in place, and says what the room will see.
  function aboutPage() {
    var full = can('full');
    var cards = [boxCard()];
    if (full) {
      var out = h('div', { class: 'msg inmsg', id: 'powerresult', role: 'status' });
      var rows = h('div', { class: 'list sp', id: 'powerbody' },
        h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'restartplayer', text: 'Restart player', onclick: function (e) {
          confirmRow('Restart the player? The picture stops for a few seconds.', 'Restart player', 'Not now', function () {
            act('POST', '/api/player/restart', {}, function () { sayAt(out, 'The player is restarting. It is back in a few seconds.'); });
          }, e.currentTarget);
        } })));
      cards.push(h('div', { class: 'card', id: 'powercard' }, h('h2', { text: 'Restart and power' }), rows, out));
    } else {
      cards.push(h('div', { class: 'card', id: 'forgetcard' }, h('h2', { text: 'This phone' }),
        h('div', { class: 'hint', text: S.device ? S.device.name + ', ' + roleName(S.device.role) : '' }),
        h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'forgetdevice', text: 'Log out', onclick: function (e) {
          logOutHere(e.currentTarget, 'Log out on this phone? The node forgets it. You will need a code, a link or the PIN to get back in.');
        } }))));
    }
    return cards;
  }
  // ---- What happened (D125): the node's own log of events, the Owner's (GET /api/events) ----------------------
  // Newest first: when (in the time of the device the panel is on), what kind, the node's own short sentence, how
  // many times, and (for the Owner, never over a support login) the device or address it was about. The whole log is
  // on Health; Now shows the last few.
  var EVENT_KINDS = { boot: 'Node', player: 'Player', renderer: 'Renderer', update: 'Update', projector: 'Projector', network: 'Network', signin: 'Sign-in', scene: 'Scene', handover: 'Other nodes' };
  function eventWhen(t) {
    var d = new Date(t * 1000), now = new Date(), two = function (n) { return (n < 10 ? '0' : '') + n; };
    var hm = two(d.getHours()) + ':' + two(d.getMinutes());
    return d.toDateString() === now.toDateString() ? hm : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + hm;
  }
  function eventRow(e, id) {
    return h('div', { class: 'item nowrow eventrow', id: id },
      h('div', { class: 'nowwords' }, h('div', { class: 'lname', text: (EVENT_KINDS[e.kind] || e.kind) + ' \u00b7 ' + eventWhen(e.t) }),
        h('span', { class: 'navstate', text: e.text + (e.n > 1 ? ' (' + e.n + ' times)' : '') + (e.who ? ' \u00b7 ' + e.who : '') })));
  }
  function eventsCard() {
    var list = h('div', { class: 'list', id: 'eventlist' }, h('div', { class: 'hint', text: 'Loading...' }));
    var note = h('div', { class: 'hint', id: 'eventnote' });
    var shown = 20, last = null, timer = null;
    var more = h('button', { class: 'btn small', id: 'eventmore', text: 'Show more', hidden: true, onclick: function () { shown += 50; draw(); } });
    var card = h('div', { class: 'card', id: 'eventscard' }, h('h2', { text: 'What happened' }), list,
      h('div', { class: 'row' }, more, h('button', { class: 'btn small', id: 'eventrefresh', text: 'Refresh', onclick: function () { look(); } })), note);
    function draw() {
      keepCursor(list, function () {
        list.textContent = '';
        var rows = last.events || [];
        rows.slice(0, shown).forEach(function (e, i) { list.appendChild(eventRow(e, 'event-' + i)); });
        if (!rows.length) list.appendChild(h('div', { class: 'state', id: 'eventnone', text: 'Nothing has happened yet that the node keeps.' }));
        more.hidden = rows.length <= shown;
      });
      note.textContent = last.note || '';
    }
    function again() { clearTimeout(timer); timer = setTimeout(function () { if (card.isConnected) look(); }, 30000); }
    function look() {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return again();          // a hidden tab asks nothing (as poll() does)
      api('GET', '/api/events').then(function (r) {
        if (!card.isConnected && card.dataset.shown) return;              // the page was left: nothing more is asked
        card.dataset.shown = '1';
        again();                                                          // (one timer, however often Refresh is pressed)
        if (held('events', look)) return;
        if (!r.ok) {                                                      // nothing of an older answer is left standing
          last = null; more.hidden = true; note.textContent = '';
          list.textContent = ''; list.appendChild(h('div', { class: 'hint', id: 'eventerr', text: (r.data.error || 'Not available') + '.' }));
          return;
        }
        last = r.data;
        draw();
      });
    }
    look();
    return card;
  }
  // The Owner's list of feedback notes (J-179, D147): the newest first, as the node keeps them, and the whole list as a file.
  var FEEDBACK_FACE = { good: 'Good', 'so-so': 'So-so', bad: 'Bad' };
  function feedbackListCard() {
    var list = h('div', { class: 'list', id: 'feedbacklist' }, h('div', { class: 'hint', text: 'Loading...' }));
    var note = h('div', { class: 'hint', id: 'feedbacknote' });
    var shown = 20, last = null;
    var more = h('button', { class: 'btn small', id: 'feedbackmore', text: 'Show more', hidden: true, onclick: function () { shown += 50; draw(); } });
    var save = h('button', { class: 'btn small', id: 'feedbackdownload', text: 'Download as a file', hidden: true, onclick: function () {
      var blob = new Blob([JSON.stringify(last, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = 'nxlx-feedback.json';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    } });
    // People without a login (the QR sticker, D147 addendum): the Owner's switch, off until he switches it on, and the
    // sticker to print. The switch is drawn when the list is read (it says what the node holds), never assumed.
    var visitorBox = h('div', { id: 'feedbackvisitors' });
    var stickerNote = h('div', { class: 'hint', id: 'feedbackstickernote' });
    var card = h('div', { class: 'card', id: 'feedbackcard' }, h('h2', { text: 'Feedback from the room' }), list,
      h('div', { class: 'row' }, more, save, h('button', { class: 'btn small', id: 'feedbackrefresh', text: 'Refresh', onclick: function () { look(); } })), note,
      visitorBox, stickerNote);
    function drawVisitors() {
      visitorBox.textContent = '';
      var on = !!(last && last.visitors);
      visitorBox.appendChild(toggle('feedbackvisitorswitch', 'Let people without a login send feedback (QR sticker)', on, function (v, sw) {
        sw.disabled = true;
        api('POST', '/api/feedback/open', { on: v }).then(function (r) {
          if (!r.ok) { say(r.data.error || 'Could not change that.', true); look(); return; }
          if (last) last.visitors = !!r.data.visitors;
          say(r.data.visitors ? 'People without a login can now send feedback from the sticker.' : 'Feedback from people without a login is switched off.');
          drawVisitors();
        });
      }, 'Off until you switch it on. Anyone on the same network who scans the sticker can send a face and a few words, one note in 10 seconds and 10 in an hour from one phone. The note says "visitor" and keeps no address, and neither does the log of the node for it. Visitors have their own share of the limits of the node and at most half of the kept notes, and a visitor note never pushes a staff note out.'));
      visitorBox.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn', id: 'feedbackprint', text: 'Print the QR sticker', onclick: printSticker })));
    }
    function printSticker() {
      if (typeof window.print !== 'function') return say('This browser cannot print.', true);
      api('GET', '/api/feedback/sticker').then(function (r) {
        if (!r.ok) { stickerNote.textContent = sentence(r.data.error || 'Could not make the sticker') + '.'; return; }
        stickerNote.textContent = r.data.on ? '' : 'The switch above is off, so the sticker will say the feedback is switched off until you turn it on.';
        printPage(h('div', { id: 'printsheet', class: 'sticker' },
          h('h1', { text: 'Tell us how the night is going' }),
          h('img', { class: 'qr-sticker', alt: 'QR code that opens the feedback page', src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.data.svg) }),
          h('p', { class: 'sticker-ask', text: 'Scan to send feedback' }),
          h('p', { class: 'sticker-url', text: r.data.url })));
      });
    }
    function when(t) { var d = new Date(t * 1000); return isNaN(d) ? '' : d.toLocaleString(); }
    function draw() {
      list.textContent = '';
      var rows = (last && last.notes) || [];
      rows.slice(0, shown).forEach(function (n, i) {
        var playing = (n.playing || []).map(function (p) { return p.output + ': ' + p.playing; }).join('; ');
        list.appendChild(h('div', { class: 'item', id: 'feedback-' + i },
          h('span', {}, h('b', { text: (FEEDBACK_FACE[n.face] || n.face) + ' · ' + n.role }), h('br'),
            n.text ? h('span', { text: n.text }) : null, n.text ? h('br') : null,
            h('span', { class: 'state', text: when(n.t) + (n.screen ? ' · ' + n.screen : '') + (playing ? ' · ' + playing : '') }))));
      });
      if (!rows.length) list.appendChild(h('div', { class: 'state', id: 'feedbacknone', text: 'No feedback yet.' }));
      more.hidden = rows.length <= shown;
      save.hidden = !rows.length;
      note.textContent = (last && last.note) || '';
    }
    function look() {
      api('GET', '/api/feedback').then(function (r) {
        if (!r.ok) {
          last = null; more.hidden = true; save.hidden = true; note.textContent = '';
          list.textContent = ''; list.appendChild(h('div', { class: 'hint', id: 'feedbackerr', text: (r.data.error || 'Not available') + '.' }));
          return;
        }
        last = r.data;
        draw();
        drawVisitors();
      });
    }
    look();
    return card;
  }

  // ---- the daily heartbeat (J-057, D149): the Owner's card on Health ----
  // A small HTTPS ping to a dead man's switch the Owner set up (healthchecks.io is one example); the service tells the phone when
  // the pings stop. Off by default. The address is a key to the Owner's check, so it is only ever shown masked.
  function heartbeatAgo(s) {
    if (s < 90) return 'just now';
    if (s < 5400) return Math.round(s / 60) + ' minutes ago';
    if (s < 172800) return Math.round(s / 3600) + ' hours ago';
    return Math.round(s / 86400) + ' days ago';
  }
  var heartbeatTimer = null;
  function heartbeatCard() {
    var msg = h('div', { class: 'msg inmsg', id: 'hbmsg', role: 'status' });
    var line = h('div', { class: 'state', id: 'hbline', text: 'Loading...' });
    var lastLine = h('div', { class: 'state', id: 'hblast' });
    var urlIn = h('input', { class: 'text-input', id: 'hburl', type: 'text', maxlength: 300, autocomplete: 'off', spellcheck: 'false',
      placeholder: 'https://hc-ping.com/your-check-id', 'aria-label': 'Ping address of your check' });
    var mins = h('select', { class: 'text-input', id: 'hbminutes', 'aria-label': 'How often to ping', onchange: function () { send({ minutes: +mins.value }); } });
    var tg = toggle('hbswitch', 'Send a heartbeat', false, function (v, sw) { send({ on: v }, sw, !v); },
      'The node pings your check on a schedule while it is running. Your service tells your phone when the pings stop. Off until you switch it on.');
    var failTg = toggle('hbfail', 'Tell the service when the player is down', false, function (v, sw) { send({ fail: v }, sw, !v); },
      'Adds /fail to the address while the player is not running, which healthchecks.io understands as a failure. Leave it off for other services.');
    var saveBtn = h('button', { class: 'btn', id: 'hbsave', text: 'Save address', onclick: function () {
      var v = urlIn.value.trim();
      if (!v) { sayAt(msg, 'Paste the check\'s ping address first.', true); return; }
      send({ url: v }, null, false, function () { urlIn.value = ''; sayAt(msg, 'The address is saved.'); });
    } });
    var forgetBtn = h('button', { class: 'btn', id: 'hbforget', text: 'Forget the address', onclick: function () {
      send({ url: '' }, null, false, function () { sayAt(msg, 'The address is forgotten and the heartbeat is off.'); });
    } });
    var testBtn = h('button', { class: 'btn grow', id: 'hbtest', text: 'Send a test ping now', onclick: function () {
      testBtn.disabled = true; sayAt(msg, 'Sending...');
      api('POST', '/api/heartbeat/test', {}).then(function (r) {
        testBtn.disabled = !!S.remote;
        if (!card.isConnected) return;
        if (!r.ok) { sayAt(msg, r.data.error || 'The test could not be sent', true); return; }
        sayAt(msg, r.data.result.text, !r.data.result.ok);
        draw(r.data);
      });
    } });
    var card = h('div', { class: 'card', id: 'heartbeatcard' }, h('h2', { text: 'Heartbeat' }),
      h('div', { class: 'list sp', id: 'hbbody' }, tg, line,
        labelled('Ping address of your check', urlIn, 'Paste the address your dead man\'s switch service gives you (it starts with https://). It is a key to your check, so the node shows only the end of it afterwards.'),
        h('div', { class: 'row' }, saveBtn, forgetBtn),
        labelled('How often', mins, 'The node pings this often. Set your service\'s period to match, and its grace time longer, for example 15 minutes and 60 minutes.'),
        failTg, h('div', { class: 'row' }, testBtn), lastLine, msg));
    function draw(d) {
      tg.sw.setAttribute('aria-checked', d.on ? 'true' : 'false');
      failTg.sw.setAttribute('aria-checked', d.fail ? 'true' : 'false');
      if (document.activeElement !== mins) {
        mins.textContent = '';
        (d.minutes_choices || []).forEach(function (m) { mins.appendChild(h('option', { value: String(m), text: 'Every ' + m + ' minutes' })); });
        mins.value = String(d.minutes);
      }
      var words = d.has_url ? 'Saved address: ' + d.url_shown + '. ' : 'No address saved yet. ';
      words += d.on ? (d.next_in === null ? 'On.' : 'On. Next ping in about ' + Math.max(1, Math.round(d.next_in / 60)) + ' minutes.') : 'Off. Nothing is sent.';
      line.textContent = words;
      var l = d.last;
      lastLine.textContent = l ? (l.ok ? 'Last ping worked' : 'Last ping failed') + ' (' + heartbeatAgo(l.ago) + ', ' + (l.how === 'test' ? 'a test' : 'by itself') + '): ' + l.text
        : 'No ping has been sent since the node started.';
      lastLine.className = 'state' + (l && !l.ok ? ' err' : '');
    }
    function send(body, sw, was, after) {
      return api('POST', '/api/heartbeat', body).then(function (r) {
        if (!card.isConnected) return;
        if (!r.ok) {
          if (sw) sw.setAttribute('aria-checked', was ? 'true' : 'false');       // back to what it was
          sayAt(msg, r.data.error || 'Could not save it', true);
          return;
        }
        sayAt(msg, '');
        draw(r.data);
        if (after) after();
      });
    }
    function again() { clearTimeout(heartbeatTimer); heartbeatTimer = setTimeout(function () { if (card.isConnected) look(); }, 30000); }
    function look() {
      clearTimeout(heartbeatTimer);
      if (document.visibilityState === 'hidden') return again();
      api('GET', '/api/heartbeat').then(function (r) {
        if (!card.isConnected && card.dataset.shown) return;
        card.dataset.shown = '1';
        again();
        if (!r.ok) { line.textContent = (r.data.error || 'Not available') + '.'; return; }
        if (document.activeElement !== urlIn) draw(r.data);
      });
    }
    if (S.remote) {                      // set and tested from the studio, never through the support tunnel
      [tg.sw, failTg.sw, urlIn, mins, saveBtn, forgetBtn, testBtn].forEach(function (el) { el.disabled = true; });
      card.querySelector('#hbbody').insertBefore(h('div', { class: 'hint', id: 'hbremote', text: 'The heartbeat is set and tested from the studio, not through remote support.' }), line);
    }
    look();
    return card;
  }
  // ---- health (the old Powersupply, Check Services and GPU Usage buttons, in plain words) ----
  var healthTimer = null;
  function healthCard() {
    var body = h('div', { class: 'list', id: 'healthbody' }, h('div', { class: 'hint', text: 'Checking...' }));
    var card = h('div', { class: 'card', id: 'healthcard' }, h('h2', { text: 'Health' }), body);
    var mark = { ok: 'OK', warn: 'Check', bad: 'Problem', unknown: '?' };
    function row(id, label, state, text) {
      return h('div', { class: 'item health-' + (state || 'unknown'), id: id },
        h('span', {}, h('b', { text: label }), h('br'), h('span', { class: 'state', text: text })),
        h('span', { class: 'badge', text: mark[state] || '?' }));
    }
    function draw(d) {
      body.textContent = '';
      body.appendChild(row('healthpower', 'Power', d.power.state, d.power.text));
      body.appendChild(row('healthtemp', 'Temperature', d.temperature.state, d.temperature.text));
      body.appendChild(row('healthplayer', 'Player', d.player.state, d.player.text));
      var busy = d.cpu_percent !== null && d.cpu_percent >= 90;
      body.appendChild(row('healthload', 'Load', busy ? 'warn' : 'ok',
        (d.cpu_percent === null ? '?' : d.cpu_percent + '% of all cores') + (d.memory_percent === null ? '' : ' · memory ' + d.memory_percent + '% of ' + d.memory_mb + ' MB')));
      d.helpers.forEach(function (x) {
        body.appendChild(row('health-' + x.name, x.label, x.running ? 'ok' : (x.name === 'nxlx-netd' ? 'unknown' : 'bad'),
          x.running ? 'Running' : (x.name === 'nxlx-netd' ? 'Not running (only needed for network settings)' : 'Not running')));
      });
      (d.projectors || []).forEach(function (x) { body.appendChild(row('healthproj-' + x.id, 'Projector: ' + x.name, x.state, x.text)); });
      (d.storage || []).forEach(function (x) { var l = storageLine(x); body.appendChild(row('healthstorage-' + String(x.id).replace(/\W/g, '-'), 'Storage', l.state, l.text)); });
      // D83: OSC on with every lock off. An Owner and an Operator are told (the box leaves it out for a Guest); the
      // locks are the Owner's, on Setup > OSC, so an Operator reads who can switch one on.
      if (d.osc_open) body.appendChild(row('healthosc', 'OSC', d.osc_open.state, can('full') ? d.osc_open.text.replace(/\.$/, '') + ' on the OSC page of Setup.' : d.osc_open.text.replace(/ Switch on a lock\.$/, '') + ' The owner can switch on a lock.'));
      body.appendChild(h('div', { class: 'field', text: 'Open the panel from another device at' }));
      body.appendChild(h('div', { class: 'list mono', id: 'healthaddr' }, d.addresses.map(function (a) { return h('div', { class: 'item' }, h('span', { text: a })); })));
      if (can('full')) body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'healthshowaddr', text: 'Show the address on the display (2 minutes)', onclick: function () {
        act('POST', '/api/access/screen', { show: true, items: ['address'], seconds: 120 }, function () { say('The address is on the display for 2 minutes.'); });
      } })));
    }
    // A look queued by an old card (a timer, or held() for after a press) does nothing: the new card's timer is not
    // touched. The first look is made before the card is on the page, so it is look() itself.
    function refresh() { if (card.isConnected) look(); }
    function look() {
      clearTimeout(healthTimer);
      healthTimer = setTimeout(function () { if (card.isConnected) refresh(); }, 5000);
      api('GET', '/api/health').then(function (r) { if (r.ok && card.isConnected && !held('health', refresh)) draw(r.data); });
    }
    look();
    return card;
  }

  function gb(n) { return (n / 1073741824).toFixed(1) + ' GB'; }
  function boxCard() {
    var now = S.status || {}, sys = now.system || {};
    var body = h('div', { class: 'list sp', id: 'boxbody' }, h('div', { class: 'hint', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'boxcard' }, h('h2', { text: 'This node' }), body);
    api('GET', '/api/system').then(function (r) {
      if (!document.getElementById('boxcard')) return;
      body.textContent = '';
      if (!r.ok) return body.appendChild(h('div', { class: 'hint', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' }));
      var d = r.data;
      function head(text) { body.appendChild(h('div', { class: 'field', text: text })); }
      head('Versions');
      body.appendChild(kv('nxlx.mastercontrol', d.version));
      body.appendChild(kv('Board', d.board || sys.model || sys.board || '?'));
      body.appendChild(kv('Player', d.mpv || '?'));
      body.appendChild(kv('System', d.os + ' · ' + d.kernel));
      body.appendChild(kv('This device', S.device ? S.device.name + ', ' + roleName(S.device.role) : ''));
      if (d.disk) {
        head('Storage');
        body.appendChild(kv('Clips', gb(d.disk.free) + ' free of ' + gb(d.disk.total)));
        body.appendChild(h('div', { class: 'progress', 'aria-hidden': 'true' }, (function () { var b = h('div', {}); b.style.width = Math.round(100 * d.disk.used / d.disk.total) + '%'; return b; })()));
      }
      head('Screens');
      if (d.output) body.appendChild(kv('Picture now', d.output.width + ' x ' + d.output.height + (d.output.refresh ? ' at ' + d.output.refresh + ' Hz' : '')));
      var modes = [];
      d.screens.forEach(function (sc) {
        body.appendChild(kv(sc.connector, sc.connected ? 'connected' : 'nothing plugged in'));
        if (sc.connected && sc.modes.length) modes.push(h('div', { class: 'hint mono', text: sc.connector + ': ' + sc.modes.join(', ') }));
      });
      if (modes.length) body.appendChild(h('details', { class: 'fold', id: 'boxmodes' }, h('summary', { text: 'Advanced: what each screen can show' }), h('div', { class: 'list sp' }, modes)));
      var c = d.clock || {};
      var boxTime = c.now ? new Date(c.now * 1000) : null;
      head('Clock');
      body.appendChild(kv('Node time', boxTime ? boxTime.toLocaleString() : '?'));
      body.appendChild(h('div', { class: c.clock_from_network === false ? 'hint warn' : 'hint', id: 'boxclockline',
        text: c.clock_from_network === true ? 'Set from the network.' : c.clock_from_network === false ? 'Not set from the network, so it may be wrong. The schedule uses this clock.' : '' }));
      if (mod('inputs-ndi')) body.appendChild(h('div', { class: 'hint', id: 'boxmarks', text: NDI_MARK }));     // NDI's terms: said on the About page
      if (!can('full') || !d.system_actions) return;
      if (c.clock_from_network === false) body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'setclock', text: 'Set the node clock to this phone\'s time', onclick: function () {
        act('POST', '/api/system/clock', { epoch: Math.round(Date.now() / 1000) }, function () { say('Node clock set.'); render(); });
      } })));
      var power = document.getElementById('powerbody'), out = document.getElementById('powerresult');
      if (!power) return;
      power.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'rebootbtn', text: 'Restart the node', onclick: function (e) {
        confirmRow('Restart the node? The show stops for about a minute.', 'Restart the node', 'Not now', function () {
          act('POST', '/api/system/reboot', { confirm: 'reboot' }, function () { sayAt(out, 'Restarting. Open the panel again in about a minute.'); });
        }, e.currentTarget);
      } })));
      power.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'poweroffbtn', text: 'Power off', onclick: function (e) {
        confirmRow('Power the node off? Someone must unplug it and plug it in again to start it.', 'Power off', 'Keep it on', function () {
          act('POST', '/api/system/poweroff', { confirm: 'poweroff' }, function () { sayAt(out, 'Powering off. Wait for the light to stop blinking before unplugging.'); });
        }, e.currentTarget);
      } })));
    });
    return card;
  }
  function kv(k, v) { return h('div', { class: 'row between' }, h('span', { text: k }), h('span', { class: 'kvv', text: String(v) })); }
  // ---- DMX and MIDI ---------------------------------------------------
  var dmxForm = { protocol: null, universe: null, start: null, allow: null };  // what was typed and not saved; survives redraws
  var dmxTimer = null, dmxAdv = false;
  // What each channel does, in the order of mctl/DMX.md (the ninth is read only if the desk sends it).
  var DMX_CHANNELS = [['Opacity', '0 to 255 is 0 to 100 percent'], ['Size', '0 to 255 is 1 to 200 percent'], ['Position X', '0 to 255 is left to right'],
    ['Speed', '0 to 255 is a quarter speed to double'], ['Volume', '0 to 255 is 0 to 100'], ['Blackout', '128 and up is on'],
    ['Pad', '6 to 11 is pad 1, 12 to 17 pad 2, and so on to pad 36'], ['Function', '50 stop, 100 pause, 150 resume, 200 fade out'],
    ['Vibes', '50 stop Vibes, 100 start Vibes, 150 next shader']];
  function moduleOn(id) { var m = S.modules.filter(function (x) { return x.id === id; })[0]; return !!(m && m.enabled); }
  function dmxCard() {
    clearTimeout(dmxTimer);
    var card = h('div', { class: 'card', id: 'dmxcard' }, h('h2', { text: 'Lighting desk' }));
    var body = h('div', { class: 'list sp', id: 'dmxbody' });
    card.appendChild(body);
    var table = h('div', { class: 'card', id: 'dmxtablecard' }, h('h2', { text: 'Channels' }));
    function count(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    function lineText(d) {
      var what = (d.protocol === 'sacn' ? 'sACN' : 'Art-Net') + ' on universe ' + d.universe;
      if (d.error) return 'Problem: ' + d.error + '. Check that no other program on the node uses the same port, then save again.';
      if (!d.listening) return 'Not listening yet.';
      return 'Listening for ' + what + '. ' + (d.received ? count(d.received) + (d.received === 1 ? ' frame' : ' frames') + ' received.' : 'Nothing received yet.');
    }
    function drawTable(d) {
      table.textContent = '';
      table.appendChild(h('h2', { text: 'Channels' }));
      var seen = d.channels || [], n = Math.min(DMX_CHANNELS.length, 513 - d.start);
      table.appendChild(h('div', { class: 'hint', id: 'dmxtablehint', text: seen.length ? 'What the desk is sending now.' : 'Levels show here once the desk sends something. Set these channels on the desk.' }));
      var rows = [];
      for (var i = 0; i < n; i++) {
        var level = typeof seen[i] === 'number' ? seen[i] : null, bar = h('div', {});
        bar.style.width = (level === null ? 0 : Math.round(100 * level / 255)) + '%';
        rows.push(h('tr', { 'data-ch': d.start + i }, h('td', { class: 'num', text: String(d.start + i) }),
          h('td', {}, h('div', { class: 'field', text: DMX_CHANNELS[i][0] + (i === 8 ? ' (optional)' : '') }), h('div', { class: 'hint', text: DMX_CHANNELS[i][1] })),
          h('td', { class: 'lvl' }, h('div', { class: 'lvlbar' }, h('div', { class: 'progress', 'aria-hidden': 'true' }, bar), h('span', { class: 'dmxlevel', text: level === null ? '-' : String(level) })))));
      }
      table.appendChild(h('table', { class: 'chan', id: 'dmxchannels' },
        h('thead', {}, h('tr', {}, h('th', { class: 'num', text: 'Ch' }), h('th', { text: 'What it does' }), h('th', { class: 'lvl', text: 'Level now' }))),
        h('tbody', {}, rows)));
    }
    function watch() {       // the state line and the levels follow the desk; the fields are left alone
      clearTimeout(dmxTimer);
      dmxTimer = setTimeout(function () {
        if (!body.isConnected) return;
        api('GET', '/api/dmx').then(function (r) {
          if (!body.isConnected) return;
          var line = document.getElementById('dmxline');
          if (r.ok && line) { line.textContent = lineText(r.data); line.className = r.data.error ? 'hint warn' : 'state'; drawTable(r.data); }
          watch();
        });
      }, 2000);
    }
    function draw(d, saved) {
      body.textContent = '';
      body.appendChild(h('div', { class: d.error ? 'hint warn' : 'state', id: 'dmxline', text: lineText(d) }));
      var f = dmxForm;
      var proto = h('select', { class: 'text-input', id: 'dmxproto' },
        [['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']].map(function (x) { return h('option', { value: x[0], text: x[1], selected: x[0] === (f.protocol === null ? d.protocol : f.protocol) }); }));
      var uni = h('input', { class: 'text-input mono', id: 'dmxuni', type: 'number', value: f.universe === null ? d.universe : f.universe });
      var start = h('input', { class: 'text-input mono', id: 'dmxstart', type: 'number', min: 1, max: 505, value: f.start === null ? d.start : f.start });
      var allow = h('input', { class: 'text-input mono', id: 'dmxallow', placeholder: '192.168.50.0/24', value: f.allow === null ? d.allow.join(', ') : f.allow });
      function nets() { return allow.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
      function changed() { return proto.value !== d.protocol || String(uni.value) !== String(d.universe) || String(start.value) !== String(d.start) || nets().join() !== d.allow.join(); }
      var bar = saveBar('dmxsave', 'Save changes', function () {
        api('POST', '/api/dmx', { protocol: proto.value, universe: parseInt(uni.value, 10), start: parseInt(start.value, 10), allow: nets() }).then(function (r) {
          if (!r.ok) return bar.say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
          dmxForm = { protocol: null, universe: null, start: null, allow: null };
          draw(r.data, true); drawTable(r.data); say('Saved');
        });
      });
      function touch() {
        dmxForm = { protocol: proto.value, universe: uni.value, start: start.value, allow: allow.value };
        bar.dirty(changed());
      }
      [proto, uni, start, allow].forEach(function (el) { el.addEventListener('input', touch); el.addEventListener('change', touch); });
      var adv = h('details', { class: 'fold', id: 'dmxadv', open: dmxAdv }, h('summary', { text: 'Advanced' }), h('div', { class: 'list sp' },
        labelled('Also accept from these networks', allow, 'Only private networks may send. Add your show network here if the desk is on another one. Separate several with commas.'),
        h('div', { class: 'hint', text: 'The node listens on UDP port ' + d.port + '.' })));
      adv.addEventListener('toggle', function () { dmxAdv = adv.open; });
      body.appendChild(labelled('Protocol', proto, 'What the desk sends. Most desks and programs can send Art-Net.'));
      body.appendChild(labelled('Universe', uni, 'The same number as on the desk.'));
      body.appendChild(labelled('Start channel', start, 'The node uses 8 channels from here. A ninth, if the desk sends it, is Vibes.'));
      body.appendChild(adv);
      body.appendChild(bar.el);
      bar.dirty(changed());
      if (saved) bar.result.textContent = 'Saved';
      body.appendChild(h('div', { class: 'hint', text: 'The first frame only sets a starting point, and the node holds its last state if the signal stops. The node only listens.' }));
      watch();
    }
    api('GET', '/api/dmx').then(function (r) {
      if (!document.getElementById('dmxcard')) return;
      if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'dmxmsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
      draw(r.data); drawTable(r.data);
    });
    return [card, table];
  }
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
    // a pairing code on the box's own display (System > People and codes switches it on): held 3 to 10 seconds, then let go
    .concat([['code_join', 'Show a one-time guest code on the display (hold 3 seconds, let go)'],
      ['code_owner', 'Show a one-time owner code on the display (hold 3 seconds, let go)']]);
  // the actions that follow a fader or knob; a shader control does both (a knob sets it, a button steps or toggles it)
  var MIDI_LEVELS = ['map_x', 'map_y', 'opacity', 'size', 'position', 'position_y', 'speed', 'volume', 'blackout_hold', 'vibes_dwell', 'shader_speed', 'shader_hue', 'shader_brightness', 'effect_amount', 'strobe_rate'];
  // What an action is called on the drawn layout of a controller: short, since a control is a small box.
  var MIDI_SHORT = { shader_speed: 'Shader speed', shader_prev: 'Previous shader', shader_next: 'Next shader', shader_hue: 'Shader colour turn',
    shader_brightness: 'Shader brightness', vibes_ambient: 'Vibes: Ambient', vibes_show: 'Vibes: Show', vibes_dwell: 'Vibes time', bank_prev: 'Bank before', bank_next: 'Next bank',
    effect_amount: 'Effect amount', effect_toggle: 'Effect on / off', effect_prev: 'Previous effect', effect_next: 'Next effect', clock_tap: 'Tap tempo',
    code_join: 'Guest code (hold)', code_owner: 'Owner code (hold)', strobe_hold: 'Strobe (hold)', strobe_rate: 'Strobe rate',
    fade: 'Fade out / in', size: 'Zoom', rotate: 'Rotate', flip_h: 'Mirror left to right', flip_v: 'Mirror top to bottom', overlay: 'Overlay', seek_back: 'Back 10 s', seek_forward: 'Forward 10 s',
    loop: 'Loop', mute: 'Sound off / on', test_pattern: 'Test pattern', pause: 'Play / pause', mapping_mode: 'Mapping mode', layer_geometry: 'Geometry',
    map_surface_next: 'Map: next surface', map_surface_prev: 'Map: surface before', map_corner_next: 'Map: next corner', map_corner_prev: 'Map: corner before',
    map_left: 'Map: left', map_right: 'Map: right', map_up: 'Map: up', map_down: 'Map: down', map_step: 'Map: step size', map_undo: 'Map: undo',
    map_x: 'Map: nudge X', map_y: 'Map: nudge Y' };
  // The parts of a controller that belong together (a control's "zone" in its profile): tinted alike in the drawing
  // and named once under it. The words are fixed here; a profile only picks among them.
  var MIDI_ZONES = [['pads', 'Pads'], ['clips', 'The clip'], ['screen', 'The screen: fade, freeze, stop, black'], ['picture', 'The picture: zoom, place, turn'], ['sound', 'Sound'],
    ['shaders', 'Shaders and Vibes'], ['effects', 'Effects'], ['room', 'Room'], ['access', 'Access']];
  function midiWhat(a) {
    if (!a) return 'Spare';
    if (a.action === 'none') return 'Nothing';
    if (a.action === 'pad') return 'Pad ' + 'ABC'[a.bank] + (a.index + 1);
    if (a.action === 'bank_pad') return 'Pad ' + (a.index + 1);
    if (a.action === 'scene') return 'Room scene';
    if (MIDI_SHORT[a.action]) return MIDI_SHORT[a.action];
    var slot = /^shader_(control|preset)_([1-8])$/.exec(a.action);
    if (slot) return 'Shader ' + slot[1] + ' ' + slot[2];
    var fx = /^effect_control_([1-8])$/.exec(a.action);
    if (fx) return 'Effect control ' + fx[1];
    var found = MIDI_ACTIONS.filter(function (x) { return x[0] === a.action; })[0];
    return found ? found[1].replace(' (fader)', '') : a.action;
  }
  var midiForm = { action: 'opacity', bank: 0, index: 0 };  // survives redraws
  var midiTimer = null, midiLightTimer = null;
  var midiSel = null;            // { ctl, id }: the control whose chooser is open on a controller's card
  var midiDrawCard = null;       // redraws the mappings card after a change made on a controller's card
  // One card per connected controller. A recognised one gets its layout drawn from its profile: every control shows
  // what it does now, lights up while it is moved, and a tap opens its chooser. Everything is textContent.
  // MIDI is the Operator's since D80, except a control that shows an access code: the box refuses an Operator who
  // sets, changes or removes one, so the page shows those to him and offers nothing for them.
  function midiOwners(name) { return name === 'code_join' || name === 'code_owner'; }
  function midiMay(action) { return can('full') || (canOp() && !(action && midiOwners(action.action))); }
  function midiChoices() { return can('full') ? MIDI_ACTIONS : MIDI_ACTIONS.filter(function (a) { return !midiOwners(a[0]); }); }
  function midiControllers() {
    var wrap = h('div', { class: 'ctlwrap', id: 'midictls', hidden: true });
    var sig = null;
    function signature(d) {
      return JSON.stringify([d.enabled, d.bank, (d.controllers || []).map(function (c) {
        return [c.name, c.connected, c.standard, c.layer, c.profile && c.profile.id, c.controls.map(function (x) { return [x.action, x.origin, x.guard]; }),
          c.lights && [c.lights.on, c.lights.state, c.lights.brightness, c.lights.testing]];
      })]);
    }
    function lights(d) {
      var cards = wrap.querySelectorAll('.ctlcard');
      (d.controllers || []).forEach(function (c, i) {
        var card = cards[i];
        if (!card || card.getAttribute('data-ctl') !== c.name) return;
        var quiet = card.querySelector('.ctlquiet');
        if (quiet) quiet.hidden = c.messages > 0;
        c.controls.forEach(function (x) {
          var el = card.querySelector('.ctl[data-id="' + x.id + '"]');
          if (!el) return;
          el.classList.toggle('lit', x.ago !== null && x.ago < 1.5);
          el.classList.toggle('wait', !!x.waiting);
          if (x.lit) el.setAttribute('data-lit', x.lit); else el.removeAttribute('data-lit');     // what its light on the controller shows now
          var val = el.querySelector('.ctlval');
          if (val) val.textContent = x.value !== null && (x.kind === 'fader' || x.kind === 'knob') ? String(x.value) : '';
        });
      });
    }
    function changed(data) { sig = signature(data); draw(data); if (midiDrawCard && document.getElementById('midicard')) midiDrawCard(data); }
    function detail(c, x) {
      var box = h('div', { class: 'ctldetail', id: 'ctldetail' });
      box.appendChild(h('div', { id: 'ctlnow', text: x.name + ': ' + midiWhat(x.action) +
        (x.origin === 'yours' ? ' (your choice' + (x.standard ? '; the standard is ' + midiWhat(x.standard) : '') + ')' :
          x.origin === 'any' ? ' (a mapping made for any controller; remove it in the list of mappings below to get the standard back)' :
          x.origin === 'standard' ? ' (standard layout)' : '') }));
      box.appendChild(h('p', { class: 'hint', text: 'Sends ' + (x.send.type === 'cc' ? 'CC ' : 'note ') + x.send.number +
        (x.unverified ? ' (from a list that the maker\'s document does not confirm)' : '') + '.' +
        (x.guard ? ' Press it twice within a second; one press does nothing.' : '') +
        (x.pickup ? ' It picks up: nothing changes until it reaches the value the node has, so nothing jumps.' : '') +
        (x.action && ['size', 'position', 'position_y', 'speed', 'shader_speed', 'shader_hue', 'shader_brightness'].indexOf(x.action.action) >= 0 ? ' The middle of the control is exactly the normal value.' : '') +
        (x.waiting ? ' It has not reached that value yet.' : '') }));
      if (!midiMay(x.action) || !midiMay(x.standard)) {
        if (canOp()) box.appendChild(h('p', { class: 'hint', id: 'ctlowners', text: 'This control shows an access code. Only the owner changes it.' }));
        return box;
      }
      var level = x.kind === 'fader' || x.kind === 'knob';
      var choices = [['none', 'Nothing (switch this control off)']].concat(midiChoices().filter(function (a) {
        return a[0].indexOf('shader_control_') === 0 || a[0].indexOf('effect_control_') === 0 || (MIDI_LEVELS.indexOf(a[0]) >= 0) === level;
      }));
      var now = x.action ? x.action.action : (x.standard ? x.standard.action : choices[1][0]);
      var action = h('select', { class: 'text-input', id: 'ctlaction', 'aria-label': 'What ' + x.name + ' does' },
        choices.map(function (a) { return h('option', { value: a[0], text: a[1], selected: a[0] === now }); }));
      var have = x.action || {};
      var bank = h('select', { class: 'text-input', id: 'ctlbank', 'aria-label': 'Bank' },
        ['A', 'B', 'C'].map(function (n, i) { return h('option', { value: i, text: 'Bank ' + n, selected: i === (have.bank || 0) }); }));
      var index = h('select', { class: 'text-input', id: 'ctlindex', 'aria-label': 'Pad' },
        Array.apply(null, Array(12)).map(function (_, i) { return h('option', { value: i, text: 'Pad ' + (i + 1), selected: i === (have.index || 0) }); }));
      // "Press twice" for what darkens the screen or changes the room: on unless the person switches it off here
      function guardable(name) { return name === 'blackout' || name.indexOf('scene_') === 0; }
      var twiceOn = x.action && guardable(x.action.action) ? !!x.guard : true;
      var twice = h('button', { class: 'switch', id: 'ctltwice', role: 'switch', 'aria-checked': twiceOn ? 'true' : 'false', 'aria-label': 'Press twice',
        onclick: function () { twiceOn = !twiceOn; twice.setAttribute('aria-checked', twiceOn ? 'true' : 'false'); twiceLabel.textContent = twiceOn ? 'On' : 'Off'; show(); } });
      var twiceLabel = h('span', { class: 'switchlabel', text: twiceOn ? 'On' : 'Off' });
      var twiceRow = h('div', { class: 'row', id: 'ctltwicerow' }, h('span', { class: 'grow', text: 'Press twice within a second (one press does nothing)' }), twiceLabel, twice);
      function chosen() {
        var a = { action: action.value };
        if (a.action === 'pad') a.bank = parseInt(bank.value, 10);
        if (a.action === 'pad' || a.action === 'bank_pad') a.index = parseInt(index.value, 10);
        if (guardable(a.action)) a.guard = twiceOn;
        return a;
      }
      // Save only when something would change: saving what is there already must not quietly store a mapping
      function unchanged() {
        var a = chosen(), now = x.action;
        if (!now) return false;
        return a.action === now.action && a.bank === now.bank && a.index === now.index && (!guardable(a.action) || a.guard === !!x.guard);
      }
      var save = h('button', { class: 'btn on pri small', id: 'ctlsave', text: 'Save', onclick: function () {
        var a = chosen();
        act('POST', '/api/midi/map', { set: { controller: c.name, control: x.id, action: a } }, function (data) { say(x.name + ' now does: ' + midiWhat(a)); changed(data); });
      } });
      function show() {
        bank.hidden = action.value !== 'pad';
        index.hidden = action.value !== 'pad' && action.value !== 'bank_pad';
        twiceRow.hidden = !guardable(action.value);
        save.disabled = unchanged();
      }
      [action, bank, index].forEach(function (el) { el.addEventListener('change', show); });
      show();
      box.appendChild(action); box.appendChild(bank); box.appendChild(index); box.appendChild(twiceRow);
      var buttons = h('div', { class: 'row wrap' }, save);
      if (x.origin === 'yours') buttons.appendChild(h('button', { class: 'btn small', id: 'ctlback', text: 'Back to the standard', onclick: function () {
        act('POST', '/api/midi/map', { reset: { controller: c.name, control: x.id } }, function (data) { say(x.name + ' is back to the standard'); changed(data); });
      } }));
      box.appendChild(buttons);
      return box;
    }
    function draw(d) {
      wrap.textContent = '';
      var list = d.enabled ? (d.controllers || []) : [];
      wrap.hidden = !list.length;
      list.forEach(function (c) {
        var card = h('div', { class: 'card ctlcard', 'data-ctl': c.name }, h('h2', { text: c.profile ? c.profile.name : c.name }));
        wrap.appendChild(card);
        var reading = c.connected ? '' : ' (not reading)';
        if (!c.profile) {
          card.appendChild(h('p', { class: 'hint ctlline', role: 'status', text: c.name + reading + ': No built-in layout for this one yet. Teach it below.' }));
          return;
        }
        var mine = c.controls.filter(function (x) { return x.origin === 'yours'; }).length;
        card.appendChild(h('p', { class: 'hint ctlline', role: 'status', text: c.profile.name + reading + ': recognised, standard layout ' + (c.standard ? 'on' : 'off') +
          (mine ? ', ' + plural(mine, 'control') + ' changed by you' : '') + '.' }));
        // a controller that has sent nothing may be in another mode: say so before anyone thinks the layout is wrong
        card.appendChild(h('p', { class: 'hint ctlquiet', hidden: c.messages > 0, text: 'Nothing received yet. Move a control.' +
          (c.profile.id === 'korg-nanokontrol2' ? ' If this is a nanoKONTROL2, hold SET MARKER and CYCLE while plugging it in (it starts in the mode it was last used in).' : '') }));
        if (can('full') || (canOp() && c.controls.every(function (x) { return midiMay(x.standard) && midiMay(x.action); }))) {
          var sw = h('button', { class: 'switch ctlstd', role: 'switch', 'aria-checked': c.standard ? 'true' : 'false', 'aria-label': 'Standard layout of ' + c.profile.name,
            onclick: function () { act('POST', '/api/midi', { controller: c.name, standard: !c.standard }, changed); } });
          card.appendChild(h('div', { class: 'row' }, h('span', { class: 'grow', text: 'Standard layout' }), h('span', { class: 'switchlabel', text: c.standard ? 'On' : 'Off' }), sw));
        }
        // Lights (the box lights the controller's own buttons): one state line, the real switch (applies on tap),
        // the brightness where the controller has one, and a test sweep. The words come from the box.
        if (c.lights) {
          var L = c.lights;
          card.appendChild(h('p', { class: 'hint ctllightline', role: 'status', text: L.line + (L.testing ? ' Testing: each light comes on in turn.' : '') }));
          if (canOp()) {
            var lsw = h('button', { class: 'switch ctllights', role: 'switch', 'aria-checked': L.on ? 'true' : 'false', 'aria-label': 'Lights of ' + c.profile.name,
              onclick: function () { act('POST', '/api/midi', { controller: c.name, lights: !L.on }, changed); } });
            card.appendChild(h('div', { class: 'row' }, h('span', { class: 'grow', text: 'Lights' }), h('span', { class: 'switchlabel', text: L.on ? 'On' : 'Off' }), lsw));
            if (L.on && L.levels) {
              card.appendChild(h('div', { class: 'row wrap' }, h('span', { class: 'grow', text: 'Brightness' }),
                h('div', { class: 'seg ctlbright', role: 'group', 'aria-label': 'Brightness of the lights of ' + c.profile.name }, ['low', 'medium', 'high'].map(function (lv) {
                  return h('button', { class: 'btn small segbtn' + (L.brightness === lv ? ' on' : ''), type: 'button', 'data-level': lv, 'aria-pressed': L.brightness === lv ? 'true' : 'false',
                    text: lv.charAt(0).toUpperCase() + lv.slice(1), onclick: function () { act('POST', '/api/midi', { controller: c.name, brightness: lv }, changed); } });
                }))));
            }
            if (L.state === 'on') {
              card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn small ctltest', type: 'button', text: 'Test lights', disabled: !!L.testing, onclick: function () {
                act('POST', '/api/midi/lights', { controller: c.name, test: true }, function (data) { say('Each light of ' + c.profile.name + ' comes on in turn, then they go back.'); changed(data); });
              } })));
            }
          }
          card.appendChild(h('p', { class: 'hint ctllightnote', text: L.note }));
        }
        // a layer that is on (D75): said in words, as its button's light says it on the controller
        if (c.layer) card.appendChild(h('p', { class: 'msg ctllayer', role: 'status', text: c.layer === 'mapping' ?
          'Mapping mode is on: the controls marked "mapping mode" choose and nudge the mapping\'s corners. Everything else works as always.' :
          'Geometry is on: the controls marked "geometry" set zoom and position; the other knobs rest. Press the flashing button to go back; it also ends by itself after two minutes without a touch.' }));
        var grid = h('div', { class: 'ctlgrid', role: 'group', 'aria-label': 'The controls of ' + c.profile.name });
        grid.style.gridTemplateColumns = 'repeat(' + c.profile.cols + ', minmax(58px, 1fr))';
        grid.style.setProperty('--cols', String(c.profile.cols));       // for a style that gives the cells another width (D54)
        var open = null;
        c.controls.forEach(function (x) {
          var chosen = !!midiSel && midiSel.ctl === c.name && midiSel.id === x.id;
          if (chosen) open = x;
          var b = h('button', { class: 'ctl ctl-' + x.kind + (x.origin === 'yours' || x.origin === 'any' ? ' mine' : '') + (x.action ? '' : ' spare') + (chosen ? ' sel' : '') + (x.light ? ' haslight' : '') + (x.zone ? ' z-' + x.zone : ''), type: 'button',
            'data-id': x.id, 'aria-pressed': chosen ? 'true' : 'false', 'aria-label': x.name + ': ' + midiWhat(x.action),
            onclick: function () { midiSel = chosen ? null : { ctl: c.name, id: x.id }; draw(d); } },
            h('span', { class: 'ctlname', text: x.name }), h('span', { class: 'ctlwhat', text: midiWhat(x.action) + (x.guard ? ' 2x' : '') }),
            // its other self in a layer: named under what it does, and in its place while that layer is on
            Object.keys(x.layers || {}).map(function (name) {
              return h('span', { class: 'ctlalt' + (c.layer === name ? ' now' : ''), 'data-layer': name,
                text: (name === 'mapping' ? 'mapping mode: ' : 'geometry: ') + (x.layers[name] ? midiWhat(x.layers[name]).replace('Map: ', '') : 'nothing') });
            }), h('span', { class: 'ctlval' }));
          b.style.gridRow = String(x.row + 1);
          b.style.gridColumn = String(x.col + 1);
          grid.appendChild(b);
        });
        card.appendChild(h('div', { class: 'ctlscroll' }, grid));
        // the zones that are on this controller, each with its tint: why a thing is where it is, said once
        var zones = MIDI_ZONES.filter(function (z) { return c.controls.some(function (x) { return x.zone === z[0]; }); });
        if (zones.length) card.appendChild(h('div', { class: 'ctlzones', role: 'list', 'aria-label': 'The parts of ' + c.profile.name },
          zones.map(function (z) { return h('span', { class: 'ctlzone z-' + z[0], role: 'listitem', text: z[1] }); })));
        if (open) card.appendChild(detail(c, open));
        card.appendChild(h('p', { class: 'hint', text: 'Move a control and it lights up here. Tap one to see' + (canOp() ? ' or change' : '') + ' what it does.' +
          (c.lights ? ' A small ring marks a control that has a light; it is filled while the node has that light on.' : '') +
          (c.controls.some(function (x) { return x.guard; }) ? ' 2x: press twice within a second.' : '') +
          (c.controls.some(function (x) { return x.action && x.action.action === 'bank_pad'; }) ? ' The pad buttons play bank ' + 'ABC'[d.bank || 0] + ' now.' : '') }));
        card.appendChild(h('p', { class: 'hint ctlnote', text: c.profile.note || c.profile.description }));
        if (mine && canOp()) card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn small ctlreset', text: 'Back to the standard for the whole controller', onclick: function (ev) {
          confirmRow('Put the ' + plural(mine, 'control') + ' you changed on ' + c.profile.name + ' back to the standard?', 'Back to the standard', 'Keep mine', function () {
            act('POST', '/api/midi/map', { reset: { controller: c.name } }, function (data) { say(c.profile.name + ' is back to the standard'); changed(data); });
          }, ev.currentTarget);
        } })));
      });
      lights(d);
    }
    function load() {
      api('GET', '/api/midi').then(function (r) {
        if (!document.getElementById('midictls')) return;         // the page was left: stop asking
        if (r.ok) {
          var now = signature(r.data);
          if (now !== sig && !document.getElementById('confirmrow')) { sig = now; draw(r.data); } else lights(r.data);
        } else { sig = null; wrap.textContent = ''; wrap.hidden = true; }
        clearTimeout(midiLightTimer);
        midiLightTimer = setTimeout(load, r.ok ? 700 : 3000);
      });
    }
    clearTimeout(midiLightTimer);
    midiLightTimer = setTimeout(load, 0);
    return wrap;
  }
  function midiCard() {
    var card = h('div', { class: 'card', id: 'midicard' }, h('h2', { text: 'Mappings' }));
    var body = h('div', { class: 'list sp', id: 'midibody' });
    card.appendChild(body);
    function describe(e) {
      var what = MIDI_ACTIONS.filter(function (a) { return a[0] === e.action; })[0];
      var ctl = (e.kind === 'note' ? 'note ' : e.kind === 'cc' ? 'CC ' : 'program ') + e.number + (e.channel ? ' ch ' + e.channel : '');
      var pad = e.action === 'pad' ? ' ' + 'ABC'[e.bank] + (e.index + 1) : e.action === 'bank_pad' ? ' ' + (e.index + 1) : '';
      return (e.source === '*' ? 'any controller' : e.source) + ' · ' + ctl + ' to ' + (what ? what[1] : e.action) + pad;
    }
    function poll() {
      clearTimeout(midiTimer);
      midiTimer = setTimeout(function () {
        if (!document.getElementById('midicard')) return;
        api('GET', '/api/midi').then(function (r) {
          if (!r.ok || !document.getElementById('midicard')) return;
          var l = r.data.learn;
          if (l.captured) return save(l.captured);
          if (l.active) {   // only the countdown changes: do not rebuild the card under the user's finger
            var el = document.getElementById('midilearning');
            if (el) el.textContent = 'Move or press a control on any controller now (' + l.seconds_left + ' s)...';
            return poll();
          }
          draw(r.data); say('Learning stopped: nothing was moved or pressed.', true);
        });
      }, 600);
    }
    function save(c) {
      var entry = { source: c.source, kind: c.kind, channel: 0, number: c.number, action: midiForm.action };
      if (midiForm.action === 'pad') entry.bank = midiForm.bank;
      if (midiForm.action === 'pad' || midiForm.action === 'bank_pad') entry.index = midiForm.index;
      act('POST', '/api/midi/map', { add: entry }, function (data) { say('Mapped: ' + describe(entry)); draw(data); });
    }
    function draw(d) {
      body.textContent = '';
      var names = d.devices.map(function (x) { return x.name + (x.connected ? '' : ' (not reading)'); });
      body.appendChild(h('div', { class: 'state', id: 'midiline', text: !d.enabled ? 'Off' : (d.devices.length ? d.devices.length + ' controller' + (d.devices.length > 1 ? 's' : '') + ': ' + names.join(', ') + (d.last ? '. Last: ' + d.last : '') : 'On, waiting for a controller to be plugged in') }));
      body.appendChild(toggle('midibuiltin', 'Built-in map', d.builtin, function (v) {
        act('POST', '/api/midi', { builtin: v }, function (data) { draw(data); say('Saved'); });
      }, 'For a controller the node does not know: notes 36 to 71 play pads, CC 20 to 25 are levels. Your own mappings win over it and over a known controller\'s layout.'));
      body.appendChild(h('div', { class: 'field', text: 'Your mappings' }));
      if (!d.map.length) body.appendChild(h('div', { class: 'hint', id: 'midinomap', text: 'None yet. A mapping makes one knob, fader or button do one thing. Choose what it should do below, tap Learn a control, then move or press it.' }));
      var maplist = h('div', { class: 'list sp', id: 'midimaplist' });
      if (d.map.length) body.appendChild(maplist);
      d.map.forEach(function (e) {
        maplist.appendChild(listRow({ cls: 'midi-entry', name: describe(e), note: midiMay(e) ? '' : 'The owner\'s: it shows an access code.',
          primary: !midiMay(e) ? null : h('button', { class: 'btn plain', text: 'Remove', 'aria-label': 'Remove ' + describe(e), onclick: function (ev) {
            confirmRow('Remove this mapping? The control goes back to what it did before.', 'Remove', 'Keep it', function () {
              act('POST', '/api/midi/map', { remove: e.id }, function (data) { draw(data); say('Mapping removed.'); });
            }, ev.currentTarget);
          } }) }));
      });
      if (d.map.length > 1) body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn', id: 'midiclear', text: 'Remove all mappings', onclick: function (ev) {
        confirmRow('Remove all ' + plural(d.map.length, 'mapping') + '?', 'Remove all', 'Keep them', function () {
          act('POST', '/api/midi/map', { clear: true }, function (data) { draw(data); });
        }, ev.currentTarget);
      } })));
      if (!d.enabled) return;
      var action = h('select', { class: 'text-input', id: 'midiaction' },
        midiChoices().map(function (a) { return h('option', { value: a[0], text: a[1], selected: a[0] === midiForm.action }); }));
      var bank = h('select', { class: 'text-input', id: 'midibank' },
        ['A', 'B', 'C'].map(function (n, i) { return h('option', { value: i, text: 'Bank ' + n, selected: i === midiForm.bank }); }));
      var index = h('select', { class: 'text-input', id: 'midiindex' },
        Array.apply(null, Array(12)).map(function (_, i) { return h('option', { value: i, text: 'Pad ' + (i + 1), selected: i === midiForm.index }); }));
      var bankWrap = labelled('Bank', bank), indexWrap = labelled('Pad', index);
      function fit() {
        bankWrap.hidden = action.value !== 'pad';
        indexWrap.hidden = action.value !== 'pad' && action.value !== 'bank_pad';
      }
      function remember() {
        midiForm = { action: action.value, bank: parseInt(bank.value, 10), index: parseInt(index.value, 10) };
        fit();
      }
      [action, bank, index].forEach(function (el) { el.addEventListener('change', remember); });
      var form = h('div', { class: 'addform', id: 'midiaddform' }, h('div', { class: 'field', text: 'Add a mapping' }),
        labelled('What it does', action), bankWrap, indexWrap);
      fit();
      if (d.learn.active) {
        form.appendChild(h('div', { class: 'msg', id: 'midilearning', role: 'status', text: 'Move or press a control on any controller now (' + d.learn.seconds_left + ' s)...' }));
        form.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'midicancel', text: 'Cancel', onclick: function () {
          clearTimeout(midiTimer); act('POST', '/api/midi/learn', { start: false }, function (data) { draw(data); });
        } })));
        poll();
      } else {
        form.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'midilearn', text: 'Learn a control', onclick: function () {
          remember();
          act('POST', '/api/midi/learn', { start: true }, function (data) { draw(data); });
        } })));
        form.appendChild(h('div', { class: 'hint', text: 'The node waits 15 seconds or so for you to move or press the control, then saves the mapping.' }));
      }
      body.appendChild(form);
    }
    midiDrawCard = draw;
    api('GET', '/api/midi').then(function (r) {
      if (!document.getElementById('midicard')) return;
      if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'midimsg', text: r.data.error || 'Not available' })); return; }
      draw(r.data);
    });
    return card;
  }
  // ---- audio output -----------------------------------------------------
  function audioCard(full) {
    var body = h('div', { class: 'list sp', id: 'audiobody' });
    var card = h('div', { class: 'card', id: 'audiocard' }, h('h2', { text: 'Sound output' }), body);
    // The node sends one entry per real output with a plain name (`outputs`, D154); `devices` is the player's whole list
    function draw(d, saved) {
      body.textContent = '';
      var devs = d.devices || [];
      function described(name) { var x = devs.filter(function (y) { return y.name === name; })[0]; return x && x.description ? x.description : name; }
      // an older node sends no `outputs`: its whole list, as before, so a fixed output still shows
      var outs = d.outputs || devs.filter(function (x) { return x.name !== 'auto'; }).map(function (x) { return { name: x.name, label: described(x.name) }; });
      var autoName = d.automatic_label || (d.automatic_is && d.automatic_is !== 'auto' ? described(d.automatic_is) : 'the player\'s own choice');
      var fixedName = d.device_label || described(d.device);
      // a saved output the player does not list now: the node plays on Automatic's pick until it is back (ensure_audio)
      var gone = d.device !== 'auto' && !devs.some(function (x) { return x.name === d.device; });
      body.appendChild(h('div', { class: 'state', id: 'audioline', text: d.device === 'auto' ?
        'Automatic: ' + autoName + '. This is the HDMI sound of the screen, when the node can tell which it is.' :
        'Fixed to ' + fixedName + (gone ? '; playing on Automatic: ' + autoName : '') + '.' }));
      if (d.automatic_note && d.device === 'auto') body.appendChild(h('div', { class: 'hint', id: 'audionote', text: d.automatic_note + '.' }));
      if (full) {
        var result = h('div', { class: 'msg inmsg', id: 'audiosaved', role: 'status', text: saved ? 'Saved' : '' });
        var sel = h('select', { class: 'text-input', id: 'audiodev', onchange: function () {
          api('POST', '/api/audio', { device: sel.value }).then(function (r) {
            if (!r.ok) return sayAt(result, (r.data.error || 'Could not change the output') + '. Choose another output, or Automatic.', true);
            say('Saved'); draw(r.data, true);
          });
        } },
          [h('option', { value: 'auto', text: 'Automatic: ' + autoName, selected: d.device === 'auto' })].concat(
            outs.map(function (x) { return h('option', { value: x.name, text: x.label, selected: x.name === d.device }); })));
        body.appendChild(labelled('Where the sound comes out', sel, 'Applies as soon as you choose.'));
        body.appendChild(result);
      }
      if (can('live')) {
        var toneOut = h('div', { class: 'msg inmsg', id: 'toneresult', role: 'status' });
        body.appendChild(h('div', { class: 'field', text: 'Test sound' }));
        body.appendChild(h('div', { class: 'hint', text: 'Five seconds of a steady tone, to check left and right.' }));
        body.appendChild(h('div', { class: 'row', id: 'tonerow' }, [['left', 'Left'], ['both', 'Both'], ['right', 'Right']].map(function (c) {
          return h('button', { class: 'btn grow', id: 'tone-' + c[0], text: c[1], onclick: function (e) {
            function go() { act('POST', '/api/testtone', { channel: c[0] }, function () { sayAt(toneOut, 'Playing a test sound: ' + c[1].toLowerCase() + '.'); poll(); }); }
            if (!playingNow()) return go();
            confirmRow('Play a test sound? It stops what is playing now.', 'Play the test sound', 'Not now', go, e.currentTarget);
          } });
        })));
        body.appendChild(toneOut);
      }
    }
    api('GET', '/api/audio').then(function (r) {
      if (!document.getElementById('audiocard')) return;
      if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'audiomsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
      draw(r.data);
    });
    return card;
  }
  // ---- the screen's mode (D90) ------------------------------------------
  // "1920x1080@60.00" -> "1920 x 1080 at 60 Hz"; null -> the screen's own mode
  function screenWords(text) {
    var m = /^(\d+)x(\d+)@(\d+\.\d\d)$/.exec(text || '');
    if (!m) return 'The screen\'s own mode';
    return m[1] + ' x ' + m[2] + ' at ' + String(parseFloat(m[3])) + ' Hz';
  }
  var screenTimer = null, screenPick = null;
  // ---- the output (D128): which connector the picture goes to, and the AV output of a Pi. The Owner's; through remote
  // support it is shown and not changed (the node refuses both writes there). A choice of connector is taken at the
  // player's next start; the AV output is in the boot files and needs a restart, and its costs are read before it is sent.
  function outputLabel(d, conn) {
    var o = (d.outputs || []).filter(function (x) { return x.connector === conn; })[0];
    return o ? o.label : conn || '';
  }
  function outputCard() {
    var body = h('div', { class: 'list sp', id: 'outputbody' }, h('div', { class: 'hint', text: 'Loading...' }));
    var out = h('div', { class: 'msg inmsg', id: 'outputmsg', role: 'status' });
    var card = h('div', { class: 'card', id: 'outputcard' }, h('h2', { text: 'Output' }), body, out);
    var remote = !!(S.device && S.device.remote), picked = null;
    var stop = function (t) { t = String(t || '').trim(); return /[.!?]$/.test(t) ? t : t + '.'; };
    function load() {
      api('GET', '/api/output').then(function (r) {
        if (!card.isConnected && card.dataset.shown) return;
        card.dataset.shown = '1';
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'outputerr', text: stop(r.data.error || 'Not available') })); return; }
        draw(r.data);
      });
    }
    // a write: the controls that sent it wait for the answer; a refusal is said in the card, and the card is read
    // again (a refusal carries no state)
    function send(path, payload, controls, done) {
      controls.forEach(function (c) { if (c) c.disabled = true; });
      api('POST', path, payload).then(function (r) {
        if (!r.ok) { sayAt(out, stop(r.data.error || 'Not changed'), true); load(); return; }
        draw(r.data);
        done(r.data);
      });
    }
    function draw(d) {
      keepCursor(body, function () {
        body.textContent = '';
        body.appendChild(h('div', { class: 'state', id: 'outputline', text: 'In use: ' + (d.using ? outputLabel(d, d.using) : 'no output') +
          (d.saved === 'auto' ? ', chosen automatically.' : ', chosen by hand: ' + stop(outputLabel(d, d.saved))) }));
        if (d.why) body.appendChild(h('div', { class: 'hint warn', id: 'outputwhy', text: stop(d.why) }));
        if (d.note) body.appendChild(h('div', { class: 'hint', id: 'outputnote', text: stop(d.note) }));
        var pick = h('select', { class: 'text-input', id: 'outputpick', 'aria-label': 'The output the picture goes to', disabled: remote },
          [h('option', { value: 'auto', text: 'Automatic (an HDMI output that has a screen first)', selected: (picked || d.saved) === 'auto' })].concat((d.outputs || []).map(function (o) {
            return h('option', { value: o.connector, text: o.label + (o.connected ? '' : ' (nothing connected)'), selected: (picked || d.saved) === o.connector });
          })));
        pick.addEventListener('change', function () { picked = pick.value; });
        var use = remote ? null : h('button', { class: 'btn', id: 'outputuse', text: 'Use', onclick: function () {
          var want = pick.value;
          send('/api/output', { output: want }, [use, pick], function (data) {
            picked = null;
            sayAt(out, 'Saved: ' + (want === 'auto' ? 'Automatic' : outputLabel(data, want)) + '. The player takes it at its next start.');
          });
        } });
        body.appendChild(h('div', { class: 'row' }, pick, use));
        if (remote) body.appendChild(h('div', { class: 'hint', id: 'outputremote', text: 'The output is changed in the room, not through remote support.' }));
        // the AV output (composite), on a Pi
        var av = d.av || {};
        body.appendChild(h('div', { class: 'k', text: 'AV output (composite)' }));
        if (!av.supported) { body.appendChild(h('div', { class: 'hint', id: 'outputavwhy', text: stop(av.why || 'This node has no AV output to switch') })); return; }
        body.appendChild(h('div', { class: 'state', id: 'outputavstate', text: av.enabled ? (av.active ? 'On.' : 'On after the next restart.') : (av.active ? 'Off after the next restart.' : 'Off.') }));
        if (av.restart_needed) body.appendChild(h('div', { class: 'hint warn', id: 'outputavrestart', text: 'A restart of the node is needed for this to take effect (About and power).' }));
        if (remote) return;
        if (!av.helper) { body.appendChild(h('div', { class: 'hint warn', id: 'outputavhelper', text: 'The system helper is not running, so the boot files cannot be changed now.' })); return; }
        var norm = av.enabled ? null : h('select', { class: 'text-input', id: 'outputavnorm', 'aria-label': 'The TV standard of the AV output' },
          (av.norms || []).map(function (n) { return h('option', { value: n, text: n + (n === av.default_norm ? ' (the usual one)' : ''), selected: n === (av.norm || av.default_norm) }); }));
        var on = !av.enabled;
        var avb = h('button', { class: 'btn', id: 'outputav', text: on ? 'Turn the AV output on' : 'Turn the AV output off', onclick: function (e) {
          var words = (av.costs || []).join(' ') || (on ? 'Turn the AV output on? A restart of the node is needed for it.' : 'Turn the AV output off? A restart of the node is needed for it.');
          if (on && av.hdmi_off && !/over the network/.test(words)) words += ' After the restart there is no HDMI picture; this panel still works over the network, to turn the AV output off again.';
          if (!on && av.hdmi_off) words += ' After the restart the HDMI output comes back.';
          confirmRow(words, on ? 'Turn it on' : 'Turn it off', 'Not now', function () {
            var payload = { enable: on, confirm: 'av' };
            if (on && norm) payload.norm = norm.value;
            send('/api/output/av', payload, [avb, norm], function (data) {
              // (the node's note is on the card already: the line under the card only says it was sent)
              sayAt(out, data.note ? '' : (on ? 'The AV output is on in the boot files.' : 'The AV output is off in the boot files.'));
            });
          }, e.currentTarget, null, 30000);                                 // (the costs are long: 30 s to read them)
        } });
        body.appendChild(h('div', { class: 'row' }, norm, avb));
      });
    }
    load();
    return card;
  }
  function screenCard() {
    clearTimeout(screenTimer);
    var body = h('div', { class: 'list sp', id: 'screenbody' }, h('div', { class: 'state', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'screencard' }, h('h2', { text: 'Screen output' }), body);
    var out = h('div', { class: 'msg inmsg', id: 'screenmsg', role: 'status' });
    function refresh() { if (card.isConnected) look(); }      // as in Health
    function look() {
      clearTimeout(screenTimer);
      api('GET', '/api/screen').then(function (r) {
        if (!card.isConnected) return;
        if (asking(card)) { screenTimer = setTimeout(refresh, 1000); return; }      // a question is open: not wiped
        if (held('screen', refresh)) return;
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'screenerr', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
        draw(r.data);
      });
    }
    function draw(d) {
      body.textContent = '';
      var p = d.pending;
      body.appendChild(h('div', { class: 'state', id: 'screenline', text: 'In use: ' + screenWords(d.used) + (d.saved === 'auto' ? ', Automatic.' : ', chosen by hand.') }));
      if (d.display) body.appendChild(h('div', { class: 'hint', id: 'screendisplay', text: 'The player draws ' + d.display.width + ' x ' + d.display.height + ' at ' + d.display.hz + ' Hz' + (d.connector ? ' on ' + d.connector : '') + '.' }));
      if (d.why) body.appendChild(h('div', { class: 'hint warn', id: 'screenwhy', role: 'status', text: d.why.charAt(0).toUpperCase() + d.why.slice(1) + '.' }));
      if (d.note) body.appendChild(h('div', { class: 'hint warn', id: 'screennote', role: 'status', text: d.note }));
      if (p) {
        var left = p.state === 'waiting' ? 'Going back in ' + p.seconds_left + ' s' : 'The player is starting with it...';
        body.appendChild(h('div', { class: 'card', id: 'screenpending', role: 'alert' },
          h('div', { class: 'field', text: 'Keep this mode? ' + screenWords(p.mode === 'auto' ? d.automatic : p.mode) + (p.mode === 'auto' ? ' (Automatic)' : '') }),
          h('div', { class: 'state', id: 'screenleft', text: left }),
          h('div', { class: 'hint', text: 'Look at the screen or projector. If the picture is wrong or black, do nothing: it goes back to ' + (p.previous === 'auto' ? 'Automatic' : screenWords(p.previous)) + ' by itself.' }),
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: 'screenkeep', text: 'Keep this mode', disabled: p.state !== 'waiting', onclick: function () {
              api('POST', '/api/screen/confirm', {}).then(function (r) { sayAt(out, r.ok ? 'Kept.' : (r.data.error || 'Could not keep it'), !r.ok); refresh(); });
            } }),
            h('button', { class: 'btn grow', id: 'screenback', text: 'Go back now', onclick: function () {
              api('POST', '/api/screen/revert', {}).then(function () { refresh(); });
            } }))));
        body.appendChild(out);
        screenTimer = setTimeout(refresh, 1000);
        return;
      }
      if (!d.modes.length) {
        body.appendChild(h('div', { class: 'hint', id: 'screennone', text: d.connected ? 'The screen\'s modes are not known yet. They are read each time the player starts.' : 'No screen is connected. Connect one and restart the player (or the node); its modes are read then.' }));
      } else {
        var current = d.saved;
        if (screenPick === null || (screenPick !== 'auto' && !d.modes.some(function (m) { return m.mode === screenPick; }))) screenPick = current;
        var sel = h('select', { class: 'text-input', id: 'screenmode', onchange: function () { screenPick = sel.value; tryBtn.disabled = sel.value === current; } },
          [h('option', { value: 'auto', text: 'Automatic (recommended)', selected: screenPick === 'auto' })].concat(
            d.modes.map(function (m) {
              return h('option', { value: m.mode, text: m.words + (m.mode === d.own ? ' (the screen\'s own)' : ''), selected: screenPick === m.mode });
            })));
        body.appendChild(labelled('Mode', sel, 'Automatic is the recommended choice' + (d.automatic ? ': here it picks ' + screenWords(d.automatic) : '') + '. The sizes and rates this screen says it takes' + (d.connector ? ' (' + d.connector + ')' : '') + '. 60 Hz suits clips made at 30 or 29.97 frames a second; 50 Hz suits clips made at 25.'));
        if (d.saved === 'auto' && d.auto_why) body.appendChild(h('div', { class: 'hint', id: 'screenauto', text: 'Automatic chose ' + d.auto_why + '.' }));
        var tryBtn = h('button', { class: 'btn on pri grow', id: 'screentry', text: 'Try this mode', disabled: screenPick === current, onclick: function (e) {
          var want = sel.value;
          confirmRow('The player restarts and the screen goes dark for a few seconds. Then you have ' + d.keep_seconds + ' seconds to keep the new mode; if you do not, it goes back by itself.',
            'Try it', 'Cancel', function () {
              sayAt(out, 'Trying it...');
              api('POST', '/api/screen', { mode: want }).then(function (r) {
                if (!r.ok) sayAt(out, (r.data.error || 'Could not try it') + '. Nothing was changed.', true);
                else { screenPick = null; draw(r.data); screenTimer = setTimeout(refresh, 1000); }
              });
            }, e.currentTarget);
        } });
        body.appendChild(h('div', { class: 'row' }, tryBtn));
      }
      body.appendChild(out);
      body.appendChild(h('div', { class: 'field', text: 'Test pattern' }));
      body.appendChild(h('div', { class: 'hint', text: 'Colour bars at the screen\'s own size, with a grid, a red border one pixel wide at the very edge and the mode in words, in place of what plays. A border you cannot see means the projector cuts the edge off.' }));
      body.appendChild(h('div', { class: 'row' }, testPattern()));
    }
    card.appendChild(statsSection());
    look();
    return card;
  }
  // ---- show stats on output (D133) ---------------------------------------
  // A debugging overlay in a corner of the node's output (frame rate, drops, decoder, clip, CPU, temperature, throttling, the
  // node's name and address). The Owner's, off by default, held only in the node's memory: it turns itself off after 15 minutes,
  // whenever the player restarts and whenever the panel's service restarts, so a page never leaves it on. Its own section of the
  // Screen output card (not inside the card's body, which is drawn again while a screen mode is tried); built once, updated in place.
  var STATS_CORNERS = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' };
  var statsTimer = null;
  function statsSection() {
    clearTimeout(statsTimer);
    var msg = h('div', { class: 'msg inmsg', id: 'statsmsg', role: 'status' });
    var line = h('div', { class: 'state', id: 'statsline', text: 'Off.' });
    var corner = h('select', { class: 'text-input', id: 'statscorner', 'aria-label': 'Corner for the stats', onchange: function () { if (tg.isOn()) send(true); } },
      Object.keys(STATS_CORNERS).map(function (k) { return h('option', { value: k, text: STATS_CORNERS[k] }); }));
    var tg = toggle('statsswitch', 'Show stats on output', false, function (v) { send(v); },
      'A small debugging overlay in a corner of the picture: frame rate and dropped frames, what is decoding and what is playing, CPU, memory, temperature and throttling, and this node\'s name and address. For checking a node, never for a show.');
    var box = h('div', { class: 'list sp', id: 'statsbox' }, h('div', { class: 'field', text: 'Debugging' }), tg,
      labelled('Corner', corner, 'Where on the picture the stats are drawn.'), line,
      h('div', { class: 'hint', id: 'statsnote', text: 'It turns itself off after 15 minutes, whenever the player restarts and whenever this panel restarts. It is hidden while a PIN or code is on the screen and during a blackout.' }), msg);
    function draw(d) {
      tg.sw.setAttribute('aria-checked', d.on ? 'true' : 'false');
      if (d.on && document.activeElement !== corner) corner.value = d.corner;
      var words = 'Off.';
      if (d.on) {
        var mins = Math.max(1, Math.round((d.seconds_left || 0) / 60));
        words = 'On in the ' + STATS_CORNERS[d.corner].toLowerCase() + ' corner' + (d.renderer ? ' (' + (d.renderer === 'new' ? 'New renderer' : 'classic player') + ')' : '') +
          (d.hidden ? '; hidden for now: ' + d.hidden : '') + '. Off by itself in ' + mins + (mins === 1 ? ' minute.' : ' minutes.');
      }
      line.textContent = words;
    }
    function look() {
      clearTimeout(statsTimer);
      api('GET', '/api/stats-overlay').then(function (r) {
        if (!box.isConnected) return;
        if (!r.ok) { line.textContent = (r.data.error || 'Not available') + '.'; return; }
        draw(r.data);
        if (r.data.on) statsTimer = setTimeout(look, 4000);      // while it is on, to show the time left and the end of it
      });
    }
    function send(on) {
      tg.sw.disabled = true;
      var body = { on: on };
      if (on) body.corner = corner.value;
      return api('POST', '/api/stats-overlay', body).then(function (r) {
        tg.sw.disabled = !!S.remote;
        if (!box.isConnected) return;
        if (!r.ok) {
          tg.sw.setAttribute('aria-checked', on ? 'false' : 'true');       // back to what it was
          sayAt(msg, r.data.error || 'Could not change it', true);
          return;
        }
        sayAt(msg, '');
        draw(r.data);
        clearTimeout(statsTimer);
        if (r.data.on) statsTimer = setTimeout(look, 4000);
      });
    }
    if (S.remote) {                      // never through the support tunnel: the room's screen is seen by someone in the room
      tg.sw.disabled = true; corner.disabled = true;
      box.insertBefore(h('div', { class: 'hint', id: 'statsremote', text: 'It is turned on from the room, not through remote support.' }), line);
    }
    look();
    return box;
  }
  // ---- the renderer (D95) -----------------------------------------------
  var RENDERER_NAMES = { classic: 'Classic (mpv)', 'new': 'New (mctl-render)' };
  var DETAIL_NAMES = { auto: 'Automatic (540 lines on a Pi 3 or 4, else the screen\'s own)', 540: '540 lines', 720: '720 lines', output: 'The screen\'s own size' };
  var FINAL_NAMES = { auto: 'Automatic (720 lines when a Pi 3 or 4 is busy, else the screen\'s own)', full: 'The screen\'s own size', 720: '720 lines, scaled by the display' };
  // Choices not applied yet survive a redraw, as autoForm's do: the look a few seconds after Use this redraws the card,
  // and a new status can build the page and this card again, and neither may put back a select the Owner has just changed.
  var renderForm = {};
  function rendererCard() {
    var body = h('div', { class: 'list sp', id: 'renderbody' }, h('div', { class: 'state', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'rendercard' }, h('h2', { text: 'Renderer' }), body);
    var out = h('div', { class: 'msg inmsg', id: 'rendermsg', role: 'status' });
    function kept(select, key) {
      if (renderForm[key] !== undefined) select.value = renderForm[key];
      select.addEventListener('change', function () { renderForm[key] = select.value; });
      return select;
    }
    function refresh() {
      api('GET', '/api/renderer').then(function (r) {
        if (!document.getElementById('rendercard') || asking(card)) return;
        body.textContent = '';
        if (!r.ok) { body.appendChild(h('div', { class: 'hint', id: 'rendererr', text: (r.data.error || 'Not available') + '.' })); return; }
        draw(r.data);
      });
    }
    function draw(d) {
      body.textContent = '';
      body.appendChild(h('div', { class: 'state', id: 'renderline', text: 'Drawing now: ' + (RENDERER_NAMES[d.drawing] || d.drawing) + '.' }));
      if (d.profile) {
        // the tier this node is in and what it gives, each with its reason (mctl/profile.py)
        body.appendChild(h('div', { class: 'state', id: 'rendertier', text: 'Settings for this node: ' + (d.profile.tier_words || d.profile.tier) + (d.profile.model ? ' (' + d.profile.model + ')' : '') }));
        if (d.profile_note) body.appendChild(h('div', { class: 'hint warn', id: 'rendertiernote', role: 'status', text: d.profile_note }));
        body.appendChild(h('div', { class: 'list', id: 'renderprofilelist' }, (d.profile.values || []).map(function (v) {
          return h('div', { class: 'hint', text: v.name + ': ' + v.value + '. ' + v.why });
        })));
      }
      if (d.why) body.appendChild(h('div', { class: 'hint warn', id: 'renderwhy', role: 'status', text: 'New was chosen; classic mpv is drawing: ' + d.why + '.' }));
      if (d.switched) body.appendChild(h('div', { class: 'hint', id: 'renderswitched', role: 'status',
        text: 'At the last change the player ended mctl-render' + (d.switched_at ? ' (' + new Date(d.switched_at * 1000).toLocaleString() + ')' : '') + ': ' + d.switched + '.' }));
      if (!d.available) body.appendChild(h('div', { class: 'hint', id: 'rendernone', text: 'mctl-render is not built on this node, so only classic mpv can draw.' }));
      var use = h('select', { class: 'text-input', id: 'renderuse' }, d.uses.map(function (u) {
        return h('option', { value: u, text: RENDERER_NAMES[u] || u, selected: u === d.use, disabled: u === 'new' && !d.available && d.use !== 'new' });
      }));
      var detail = h('select', { class: 'text-input', id: 'renderdetail' }, d.details.map(function (v) {
        return h('option', { value: String(v), text: DETAIL_NAMES[v] || String(v), selected: v === d.detail });
      }));
      kept(use, 'use');
      kept(detail, 'detail');
      body.appendChild(labelled('Renderer', use, 'Classic is the player as it always was. New is the node\'s own renderer, a first step towards layers and live visuals; if it fails to start the node goes back to classic by itself.'));
      body.appendChild(labelled('Picture detail inside (new only)', detail, 'The new renderer draws the clip at this size and scales it to the screen once.'));
      // sources (D101): how many clips the new renderer can play side by side for the mapping's surfaces, up to the board's cap
      var src = d.sources || null, sources = null;
      if (src && src.cap >= 1) {
        var counts = [];
        for (var n = 1; n <= src.cap; n++) counts.push(n);
        sources = h('select', { class: 'text-input', id: 'rendersources' },
          [h('option', { value: 'auto', text: 'Automatic: ' + src['default'] + ' on this node', selected: src.chosen === null })].concat(
            counts.map(function (n) { return h('option', { value: String(n), text: n + (n === 1 ? ' source' : ' sources'), selected: src.chosen === n }); })));
        kept(sources, 'sources');
        body.appendChild(labelled('Sources (new only)', sources, 'Clips the new renderer can play at once, one per source, for the mapping\'s surfaces. A source with nothing loaded costs nothing; each one that plays costs decoding. Up to ' + src.cap + ' on this node.'));
      }
      // the final pass (D108): drawn at the screen's size, or at 720 lines with the display's scaler bringing it up
      var final_ = null;
      if (d.finals) {
        final_ = h('select', { class: 'text-input', id: 'renderfinal' }, d.finals.map(function (v) {
          return h('option', { value: String(v), text: FINAL_NAMES[v] || String(v), selected: v === d.final });
        }));
        kept(final_, 'final');
        body.appendChild(labelled('Final picture (new only)', final_, 'Drawing the final picture at 720 lines leaves the graphics chip more room and steadier motion at 4 sources with the mapping on. Mapped edges and on-screen text get a little softer, and thin lines in a squeezed mapped area can break into dashes, so Automatic does it only while the node is busy, and goes back when the load is lighter.'));
        if (d.final_now) {
          var small = d.final_now.final === 720;
          body.appendChild(h('div', { class: 'hint', id: 'renderfinalnow', role: 'status',
            text: 'Final picture now: ' + (small ? '720 lines, scaled to the screen by the display' : 'the screen\'s own size') + (d.final_now.why ? ': ' + d.final_now.why : '') + '.' }));
        }
      }
      var go = h('button', { class: 'btn on pri grow', id: 'renderapply', text: 'Use this', onclick: function (e) {
        var want = { use: use.value, detail: /^\d+$/.test(detail.value) ? parseInt(detail.value, 10) : detail.value };
        if (final_) want.final = /^\d+$/.test(final_.value) ? parseInt(final_.value, 10) : final_.value;
        if (sources) want.sources = sources.value === 'auto' ? 'auto' : parseInt(sources.value, 10);
        confirmRow('The player restarts and the screen goes dark for a few seconds.', 'Restart with it', 'Cancel', function () {
          sayAt(out, 'Restarting the player...');
          api('POST', '/api/renderer', want).then(function (r) {
            if (!r.ok) sayAt(out, (r.data.error || 'Could not change it') + '. Nothing was changed.', true);
            else { renderForm = {}; sayAt(out, 'Saved. The player is restarting.'); draw(r.data); setTimeout(refresh, 6000); }
          });
        }, e.currentTarget);
      } });
      body.appendChild(h('div', { class: 'row' }, go));
      body.appendChild(out);
    }
    refresh();
    return card;
  }
  // ---- autostart -------------------------------------------------------
  var autoForm = null;  // survives redraws: { mode, file, preset, loop, delay }; null while nothing was changed
  var autoTried = '';   // what "Try it now" answered, said under the button by the redraw that follows
  function autostartCard(full) {
    var body = h('div', { class: 'list sp', id: 'autobody' });
    var card = h('div', { class: 'card', id: 'autocard' }, h('h2', { text: 'At power-up' }), body);
    var MODES = [['off', 'Nothing: the node waits for you'], ['file', 'Play one clip'], ['all', 'Play every clip'], ['slideshow', 'Slideshow of the pictures'],
      ['pad', 'Play a pad'], ['usb', 'Play a USB drive (and any drive plugged in later)'], ['vibes', 'Start Vibes'], ['preset', 'Old start script']];
    function padName(p) {
      var b = (S.banks || [])[p[0]], pad = b && b.pads && b.pads[p[1]];
      return 'Bank ' + (p[0] + 1) + ', pad ' + (p[1] + 1) + (pad && (pad.label || pad.file || padShaderNice(padShader(pad))) ? ': ' + (pad.label || pad.file || padShaderNice(padShader(pad))) : '');
    }
    function draw(d) {
      body.textContent = '';
      var cfg = d.config;
      var c = autoForm || { mode: cfg.mode, file: cfg.file, preset: cfg.preset, loop: cfg.loop, delay: cfg.delay,
        shuffle: !!cfg.shuffle, seconds: cfg.seconds || 10, pad: cfg.pad || [0, 0] };
      var detail = cfg.mode === 'file' ? ' (' + cfg.file + ')' : cfg.mode === 'preset' ? ' (' + cfg.preset + ')' :
        cfg.mode === 'pad' ? ' (' + padName(cfg.pad || [0, 0]) + ')' : cfg.mode === 'slideshow' ? ' (' + (cfg.seconds || 10) + ' s a picture)' : '';
      var line = cfg.mode === 'off' ? 'Off: the node waits for you at power-up.' :
        'On: ' + MODES.filter(function (m) { return m[0] === cfg.mode; })[0][1] + detail + (cfg.shuffle ? ', shuffled' : '') + ', after ' + cfg.delay + ' s.';
      body.appendChild(h('div', { class: 'state', id: 'autoline', text: line }));
      if (d.last) body.appendChild(h('div', { class: d.last.ok ? 'hint' : 'hint warn', id: 'autolast', text: 'Last run ' + d.last.at + ': ' + (d.last.ok ? 'started' : 'failed, ' + d.last.message) }));
      if (!full) return;
      var vibesOff = !moduleOn('shaders');
      var mode = h('select', { class: 'text-input', id: 'automode' },
        MODES.map(function (m) { return h('option', { value: m[0], text: m[1] + (m[0] === 'vibes' && vibesOff ? ' (Vibes is off)' : ''), selected: m[0] === c.mode }); }));
      var file = h('select', { class: 'text-input', id: 'autofile' },
        S.media.length ? S.media.map(function (n) { return h('option', { value: n, text: n, selected: n === (c.file || S.media[0]) }); }) : [h('option', { value: '', text: 'No clips on the node yet' })]);
      var preset = h('input', { class: 'text-input mono', id: 'autopreset', placeholder: 'startlessonce05', value: c.preset, autocomplete: 'off' });
      var pads = [];
      (S.banks || []).forEach(function (bk, bi) { (bk.pads || []).forEach(function (pd, pi) { if (pd.file || padShader(pd)) pads.push([bi, pi]); }); });
      var pad = h('select', { class: 'text-input', id: 'autopad' }, pads.length ? pads.map(function (p) {
        return h('option', { value: p.join(','), text: padName(p), selected: p[0] === c.pad[0] && p[1] === c.pad[1] });
      }) : [h('option', { value: '', text: 'No pad has a clip or a shader yet' })]);
      var seconds = h('input', { class: 'text-input mono', id: 'autoseconds', type: 'number', min: 1, max: 3600, value: c.seconds });
      var shuffle = h('select', { class: 'text-input', id: 'autoshuffle' },
        [[false, 'In name order'], [true, 'Shuffled']].map(function (o) { return h('option', { value: String(o[0]), text: o[1], selected: o[0] === c.shuffle }); }));
      var loop = h('select', { class: 'text-input', id: 'autoloop' },
        [[true, 'Play it again, for ever'], [false, 'Stop after one time']].map(function (o) { return h('option', { value: String(o[0]), text: o[1], selected: o[0] === c.loop }); }));
      var delay = h('input', { class: 'text-input mono', id: 'autodelay', type: 'number', min: 0, max: 120, value: c.delay });
      var wrap = { file: labelled('Clip', file), preset: labelled('Start script name', preset, 'The name of an old start script, as it was called on the old node.'),
        pad: labelled('Pad', pad), seconds: labelled('Seconds a picture', seconds), shuffle: labelled('Order', shuffle),
        loop: labelled('When it ends', loop), delay: labelled('Wait after power-up (seconds)', delay, 'Gives a projector or a screen time to wake before the picture starts.') };
      var off = offNotice('autovibesoff', 'vibes', 'Vibes', function () { draw(d); });
      var tryNote = h('span', { class: 'hint', id: 'autotestnote' });
      var tryBtn = h('button', { class: 'btn', id: 'autotest', text: 'Try it now', onclick: function () {
        act('POST', '/api/autostart/test', {}, function (data) {
          autoTried = data.last ? (data.last.ok ? 'Started.' : 'It did not start: ' + data.last.message) : 'Started.';
          draw(data);
        });
      } });
      var bar = saveBar('autosave', 'Save changes', function () {
        remember();
        var b = { mode: autoForm.mode, loop: autoForm.loop, delay: autoForm.delay, shuffle: autoForm.shuffle };
        if (autoForm.mode === 'file') b.file = autoForm.file;
        if (autoForm.mode === 'preset') b.preset = autoForm.preset;
        if (autoForm.mode === 'pad') b.pad = autoForm.pad;
        if (autoForm.mode === 'slideshow') b.seconds = autoForm.seconds;
        api('POST', '/api/autostart', b).then(function (r) {
          if (!r.ok) return bar.say(r.data.error || 'Could not save. Check the fields and try again.', true);
          autoForm = null; autoTried = 'Saved'; draw(r.data); say('Saved');
        });
      }, tryBtn);
      function remember() {
        autoForm = { mode: mode.value, file: file.value, preset: preset.value, loop: loop.value === 'true', delay: parseFloat(delay.value || '0'),
          shuffle: shuffle.value === 'true', seconds: parseFloat(seconds.value || '10'), pad: pad.value ? pad.value.split(',').map(Number) : [0, 0] };
      }
      function show() {
        var m = mode.value;
        wrap.file.hidden = m !== 'file'; wrap.preset.hidden = m !== 'preset'; wrap.pad.hidden = m !== 'pad';
        wrap.seconds.hidden = m !== 'slideshow';
        wrap.shuffle.hidden = ['all', 'slideshow', 'usb'].indexOf(m) < 0;
        wrap.loop.hidden = ['file', 'all', 'slideshow'].indexOf(m) < 0;
        wrap.delay.hidden = m === 'off';
        off.hidden = !(m === 'vibes' && !moduleOn('shaders'));
        var dirty = !!autoForm;
        bar.dirty(dirty);
        tryBtn.disabled = dirty || cfg.mode === 'off' || !can('live');
        tryNote.textContent = dirty ? 'Save first to try it.' : cfg.mode === 'off' ? 'Nothing is set to happen at power-up.' : '';
      }
      [mode, file, preset, pad, seconds, shuffle, loop, delay].forEach(function (el) {
        el.addEventListener('input', function () { remember(); show(); });
        el.addEventListener('change', function () { remember(); show(); });
      });
      body.appendChild(labelled('What happens at power-up', mode));
      body.appendChild(off);
      ['file', 'preset', 'pad', 'seconds', 'shuffle', 'loop', 'delay'].forEach(function (k) { body.appendChild(wrap[k]); });
      body.appendChild(bar.el);
      body.appendChild(tryNote);
      show();
      if (autoTried) { bar.result.textContent = autoTried; bar.result.className = 'msg inmsg' + (/did not/.test(autoTried) ? ' err' : ''); autoTried = ''; }
      body.appendChild(h('div', { class: 'hint', text: 'It runs when the node starts, and again if the player is restarted after a crash. A Stop from the panel is not undone. "Play a USB drive" also plays each new drive the moment it is plugged in.' }));
    }
    api('GET', '/api/autostart').then(function (r) {
      if (!document.getElementById('autocard')) return;
      if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'automsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
      draw(r.data);
    });
    return card;
  }
  // ---- streams (SRT, RTSP, RTMP) --------------------------------------
  var streamForm = { name: '', url: '' };  // survives redraws
  function streamsCard(full) {
    var body = h('div', { class: 'list sp', id: 'streambody' });
    var card = h('div', { class: 'card', id: 'streamcard' }, h('h2', { text: 'Streams' }), body);
    function draw(d) {
      body.textContent = '';
      var playing = ((S.status && S.status.player) || {}).stream;
      if (!d.streams.length) body.appendChild(h('div', { class: 'empty', id: 'streamempty', text: 'No streams yet. A stream is live video from a camera or another computer on the network.' +
        (full ? ' Type its address below to save it; then it plays like a clip.' : '') }));
      d.streams.forEach(function (st) {
        body.appendChild(listRow({ cls: 'stream-entry', data: st.id, name: st.name, sub: st.url, key: 'stream-' + st.id, redraw: function () { draw(d); },
          state: playing === st.name ? 'Playing now' : '',
          primary: can('live') ? h('button', { class: 'btn on pri', text: 'Play', 'aria-label': 'Play ' + st.name,
            onclick: function () { act('POST', '/api/play', { stream: st.id }, function () { say('Playing ' + st.name); poll(); }); } }) : null,
          more: full ? [h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + st.name, onclick: function (e) {
            confirmRow('Remove ' + st.name + '? Its address is forgotten.', 'Remove', 'Keep it', function () {
              act('POST', '/api/streams', { action: 'remove', id: st.id }, function (data) { moreOpen = null; draw(data); say(st.name + ' is removed.'); });
            }, e.currentTarget);
          } })] : null }));
      });
      if (!full) return;
      body.appendChild(addBlock('stream', 'a stream', !d.streams.length, function (cancel) {
        var name = h('input', { class: 'text-input', id: 'streamname', placeholder: 'Stage camera', maxlength: 40, value: streamForm.name });
        var url = h('input', { class: 'text-input mono', id: 'streamurl', placeholder: 'srt://192.168.1.20:9000', value: streamForm.url, autocomplete: 'off' });
        var err = h('div', { class: 'msg inmsg', id: 'streamerr', role: 'alert' });
        name.addEventListener('input', function () { streamForm.name = name.value; });
        url.addEventListener('input', function () { streamForm.url = url.value; });
        return h('div', { class: 'addform', id: 'streamform' }, h('div', { class: 'field', text: 'Add a stream' }),
          labelled('Name', name), labelled('Address', url, 'Starts with srt://, rtsp:// or rtmp://. A login in the address is kept on the node and hidden here.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: 'streamadd', text: 'Add', onclick: function () {
              api('POST', '/api/streams', { action: 'add', name: streamForm.name, url: streamForm.url }).then(function (r) {
                if (!r.ok) return sayAt(err, r.data.error || 'Could not add the stream. Check the address.', true);
                streamForm.name = ''; streamForm.url = ''; addOpen.stream = false; draw(r.data); say('Stream added.');
              });
            } }),
            cancel ? h('button', { class: 'btn grow', id: 'streamcancel', text: 'Cancel', onclick: cancel }) : null),
          err);
      }, function () { draw(d); }));
    }
    api('GET', '/api/streams').then(function (r) {
      if (!document.getElementById('streamcard')) return;
      if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'streammsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
      draw(r.data);
    });
    return card;
  }
  // ---- Render nodes (mctl/render.py, D94). The box cues a render node (Max/Jitter first, by decision) over
  // OSC and shows its NDI picture. The list is the Owner's; an Operator sees each node's health and sends a cue by
  // hand. OSC over UDP has no reply, so the page says "sent", never "received".
  var renderForm = { name: '', host: '', port: '7400', ndi: '', profile: 'max' };
  var RENDER_PICTURE = { none: 'No NDI picture chosen', off: 'NDI input is off', not_allowed: 'Its NDI source is not allowed any more',
    unknown: 'The node cannot tell whether its picture is there', here: 'Its picture is on the network', away: 'Its picture is not on the network now' };
  // (its own name: the controllers' card has an agoWords of its own, declared later, which would win: 2026-11-08)
  function renderAgo(s) { return s == null ? '' : s < 60 ? s + ' s ago' : s < 7200 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; }
  function renderState(n) {
    if (n.showing) return st('active', 'Its picture is on the screen');
    if (n.error) return st('problem', n.error);
    if (n.picture === 'away' || n.picture === 'not_allowed' || n.picture === 'unknown') return st('check', RENDER_PICTURE[n.picture]);
    if (n.picture === 'none' || n.picture === 'off') return st('setup', RENDER_PICTURE[n.picture]);
    return st('ready', n.last_sent_ago != null ? 'Cue sent ' + renderAgo(n.last_sent_ago) + ' (no reply over UDP)' : RENDER_PICTURE.here);
  }
  // A cue's arguments as the person types them: one row each, a type and a value, at most `max`.
  function argRows(args, max, idp) {
    var box = h('div', { class: 'list', id: idp + 'args' });
    function draw() {
      box.textContent = '';
      args.forEach(function (a, i) {
        var type = h('select', { class: 'text-input', id: idp + 'argtype' + i, 'aria-label': 'Type of argument ' + (i + 1) },
          ['int', 'float', 'string', 'bool'].map(function (t) { return h('option', { value: t, text: t, selected: t === a.type }); }));
        var value = h('input', { class: 'text-input mono', id: idp + 'argvalue' + i, 'aria-label': 'Value of argument ' + (i + 1), value: String(a.value), maxlength: 64 });
        type.addEventListener('change', function () { a.type = type.value; });
        value.addEventListener('input', function () { a.value = value.value; });
        box.appendChild(h('div', { class: 'row' }, type, value, h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove argument ' + (i + 1),
          onclick: function () { args.splice(i, 1); draw(); } })));
      });
      if (args.length < max) box.appendChild(h('button', { class: 'btn', id: idp + 'argadd', text: '+ Add an argument', onclick: function () { args.push({ type: 'float', value: '0' }); draw(); } }));
    }
    draw();
    return box;
  }
  // The typed values as the box takes them; a value that is not of its type is said, and nothing is sent.
  function argsOut(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i], v = String(a.value).trim();
      if (a.type === 'int') { if (!/^-?[0-9]{1,10}$/.test(v)) return 'Argument ' + (i + 1) + ' is not a whole number.'; out.push({ type: 'int', value: parseInt(v, 10) }); }
      else if (a.type === 'float') { if (v === '' || isNaN(Number(v))) return 'Argument ' + (i + 1) + ' is not a number.'; out.push({ type: 'float', value: Number(v) }); }
      else if (a.type === 'bool') { if (!/^(true|false|1|0|on|off)$/i.test(v)) return 'Argument ' + (i + 1) + ' is true or false.'; out.push({ type: 'bool', value: /^(true|1|on)$/i.test(v) }); }
      else out.push({ type: 'string', value: String(a.value) });
    }
    return out;
  }
  // A profile's cues (the "max" profile is this project's /nxlx/ scheme): choosing one fills the address and the
  // argument rows, which stay editable; what is sent is an ordinary cue.
  function profilePick(profiles, profile, onPick, idp) {
    var p = profiles && profiles[profile];
    if (!p) return null;
    var keys = Object.keys(p.cues);
    var sel = h('select', { class: 'text-input', id: idp + 'template', 'aria-label': 'A cue of ' + p.name },
      [h('option', { value: '', text: 'A cue of ' + p.name + '...' })].concat(keys.map(function (k) { return h('option', { value: k, text: p.cues[k].label + ' (' + p.cues[k].address + ')' }); })));
    sel.addEventListener('change', function () {
      var c = p.cues[sel.value];
      if (c) onPick(c.address, c.args.map(function (a) { return { type: a.type, value: a.type === 'string' ? a.name : a.type === 'bool' ? 'true' : String(a.min || 0) }; }));
    });
    return sel;
  }
  // ---- Sound reactivity (mctl/sound.py, mctl/soundout.py, D96). The Owner chooses the capture device, the gain trim,
  // on and off and whether the values go out over OSC; an Operator sees the meter and moves a shader input with it.
  // The box analyses levels only: the page says so first. A support session may not switch capture or sending on.
  var soundTimer = null, soundMeterTimer = null, soundMapForm = null, soundAdvOpen = false;
  var SOUND_SOURCES = [['level', 'The level (smoothed)'], ['beat', 'The beat (how busy it is)']];
  function soundInCards(full) {
    var body = h('div', { class: 'list sp', id: 'soundbody' }, h('div', { class: 'hint', text: 'Looking...' }));
    var meter = h('div', { class: 'list sp', id: 'soundmeter', 'aria-live': 'off' });
    var card = h('div', { class: 'card', id: 'soundcard' }, h('h2', { text: 'Sound reactivity' }),
      h('div', { class: 'hint', id: 'soundprivacy', text: '' }), body, meter);
    var mapBody = h('div', { class: 'list sp', id: 'soundmapbody' });
    var mapCard = h('div', { class: 'card', id: 'soundmapcard' }, h('h2', { text: 'A shader input that follows the sound' }),
      h('div', { class: 'hint', id: 'soundslow', text: '' }), mapBody);
    var bars = null;
    function bar(id, label) {
      var fill = h('div', {});
      var val = h('span', { class: 'hint', id: id + 'val', text: '' });
      var row = h('div', { class: 'fieldwrap', id: id }, h('div', { class: 'rot between' }, h('span', { text: label }), val),
        h('div', { class: 'progress', 'aria-hidden': 'true' }, fill));
      return { row: row, fill: fill, val: val };
    }
    function drawMeter(d) {
      meter.textContent = '';
      bars = { level: bar('soundlevel', 'Level'), env: bar('soundenv', 'Envelope'), bands: [] };
      meter.appendChild(bars.level.row);
      meter.appendChild(bars.env.row);
      (d.bands || []).forEach(function (b) {
        var x = bar('soundband' + b.n, b.name.charAt(0).toUpperCase() + b.name.slice(1) + ' (' + b.low + ' to ' + b.high + ' Hz)');
        bars.bands.push(x);
        meter.appendChild(x.row);
      });
      bars.beat = h('span', { class: 'chip', id: 'soundbeat', text: 'Beat' });
      bars.tempo = h('span', { class: 'hint', id: 'soundtempo', text: '' });
      bars.note = h('div', { class: 'hint', id: 'soundmeternote', role: 'status', text: '' });
      meter.appendChild(h('div', { class: 'row' }, bars.beat, ' ', bars.tempo));
      meter.appendChild(bars.note);
      showLevels(d.levels);
    }
    function setBar(b, v, text) {
      b.fill.style.width = Math.round(100 * Math.max(0, Math.min(1, v || 0))) + '%';
      b.val.textContent = text;
    }
    function showLevels(l) {
      if (!bars) return;
      var live = !!(l && l.capturing);
      setBar(bars.level, live ? l.level : 0, live ? l.db.toFixed(1) + ' dB' + (l.clipped ? ', clipping' : '') : '');
      setBar(bars.env, live ? l.envelope : 0, '');
      bars.bands.forEach(function (b, i) { setBar(b, live ? (l.bands[i] || 0) : 0, ''); });
      bars.beat.className = 'chip' + (live && l.pulse > 0.3 ? ' chip-active' : '');
      bars.tempo.textContent = live && l.bpm > 0 ? 'About ' + Math.round(l.bpm) + ' BPM' + (l.confidence < 0.6 ? ' (not sure)' : '') : '';
      bars.note.textContent = !live ? 'Nothing is being heard now: the meter moves while the node listens.' : l.bands_hidden ? 'Through remote support the bands are not shown.' : 'The bands are averaged over 200 ms.';
    }
    function meterLoop() {
      clearTimeout(soundMeterTimer);
      if (!document.getElementById('soundmeter')) return;
      if (document.visibilityState === 'hidden') { soundMeterTimer = setTimeout(meterLoop, 1000); return; }
      api('GET', '/api/sound/levels').then(function (r) {
        if (!document.getElementById('soundmeter')) return;
        if (r.ok) showLevels(r.data.levels);
        soundMeterTimer = setTimeout(meterLoop, 125);
      });
    }
    function post(change, done) {
      api('POST', '/api/sound', change).then(function (r) {
        if (!r.ok) { say(ndiSentence(r.data.error || 'could not change it'), true); refresh(); return; }
        if (done) say(done);
        draw(r.data);
      });
    }
    function stateLine(d) {
      var hlp = d.helper || {};
      if (!hlp.running) return ['problem', 'The sound service (nxlx-sound) is not running on this node. Restarting the node usually brings it back.'];
      if (!d.config.on) return ['off', 'Off. Nothing is listened to.'];
      if (d.config.source !== 'device') {
        var nm = (d.inputs.filter(function (x) { return x.id === d.config.source; })[0] || {}).name || d.config.source;
        if (d.meter_why && (d.config.source === 'box' || d.config.source === 'ndi')) return ['problem', ndiSentence(d.meter_why)];
        if (hlp.state === 'capturing') return ['active', 'Taking the levels of: ' + nm + '.'];
        return ['check', nm + ': ' + ndiSentence(d.feed_why || hlp.why || 'waiting for it')];
      }
      if (!d.config.device) return ['setup', 'On, but no capture device is chosen.'];
      if (!d.plugged) return ['problem', d.config.device + ' is not plugged in now.'];
      if (hlp.state === 'capturing') return ['active', 'Listening to ' + d.config.device + (typeof hlp.cpu_percent === 'number' ? '. The service uses about ' + hlp.cpu_percent + ' percent of one core.' : '.')];
      return ['problem', ndiSentence(hlp.why || 'it is not listening')];
    }
    function draw(d) {
      document.getElementById('soundprivacy').textContent = d.privacy;
      body.textContent = '';
      var s = stateLine(d);
      body.appendChild(h('div', { class: 'state', id: 'soundstate', role: 'status' }, h('span', { class: 'chip chip-' + s[0], text: CHIPS[s[0]] || '' }), ' ', h('span', { text: s[1] })));
      // The source (D97): the Owner and an Operator switch between the ones the Owner allowed; it never switches listening on
      var allowed = (d.inputs || []).filter(function (x) { return x.allowed; });
      if (canOp() && allowed.length > 1) {
        var src = h('select', { class: 'text-input', id: 'soundsource' }, allowed.map(function (x) {
          return h('option', { value: x.id, text: x.name + (x.bands ? '' : ' (no bands)'), selected: x.id === d.config.source });
        }));
        src.addEventListener('change', function () {
          api('POST', '/api/sound/source', { source: src.value }).then(function (r) {
            if (!r.ok) { say(ndiSentence(r.data.error || 'could not switch'), true); return refresh(); }
            say('The source is now: ' + src.options[src.selectedIndex].textContent + '.'); draw(r.data);
          });
        });
        body.appendChild(labelled('Source', src, 'What the node listens to. The node\'s own sound is what the clip or the NDI stream plays, measured inside the player; it gives the level and the beat, not the bands.'));
      }
      if (full) {
        body.appendChild(toggle('soundon', 'Listen to the capture device', !!d.config.on, function (v) {
          post({ on: v }, v ? 'The node listens to the capture device now (levels only).' : 'The node no longer listens.');
        }, d.remote ? 'Through remote support it can be switched off, never on: a helper does not start listening to the room.' : 'Off by default. The node keeps no sound: only the levels below.'));
        var dev = h('select', { class: 'text-input', id: 'sounddevice', disabled: !!(d.remote && d.config.on) },
          [h('option', { value: '', text: d.devices.length ? 'None' : 'No capture device is plugged in' })].concat(d.devices.map(function (x) {
            return h('option', { value: x.id, text: x.name + ' (' + x.id + ')', selected: x.id === d.config.device });
          })));
        if (d.config.device && !d.plugged) dev.appendChild(h('option', { value: d.config.device, text: d.config.device + ' (not plugged in now)', selected: true }));
        dev.addEventListener('change', function () { post({ device: dev.value }, dev.value ? 'Capture device chosen.' : 'No capture device.'); });
        body.appendChild(labelled('Capture device', dev, 'A USB audio input or a line in. The list is what the node sees now.'));
        if (d.config.device && d.channels > 1) {
          var chs = [['mix', 'All inputs mixed']].concat(Array.apply(null, Array(d.channels)).map(function (_, i) {
            return [String(i + 1), d.channels === 2 ? (i ? 'Right (input 2)' : 'Left (input 1)') : 'Input ' + (i + 1)];
          }));
          var ch = h('select', { class: 'text-input', id: 'soundchannel', disabled: !!(d.remote && d.config.on) }, chs.map(function (c) {
            return h('option', { value: c[0], text: c[1], selected: String(d.config.channel) === c[0] });
          }));
          ch.addEventListener('change', function () { post({ channel: ch.value === 'mix' ? 'mix' : parseInt(ch.value, 10) }, 'Input chosen.'); });
          body.appendChild(labelled('Input', ch, 'This device has ' + d.channels + ' inputs.'));
        }
        var gain = h('select', { class: 'text-input', id: 'soundgain' }, [-24, -18, -12, -6, 0, 6, 12, 18, 24].map(function (g) {
          return h('option', { value: String(g), text: (g > 0 ? '+' : '') + g + ' dB', selected: Math.round(d.config.gain_db) === g });
        }));
        gain.addEventListener('change', function () { post({ gain_db: parseInt(gain.value, 10) }, 'Gain trim set.'); });
        body.appendChild(labelled('Gain trim', gain, 'Moves the levels up or down, not the sound itself. Raise it for a quiet input.'));
        body.appendChild(h('div', { class: 'hint warn', id: 'soundbandwarn', text: d.bands_warning }));
        body.appendChild(toggle('soundoscstate', 'Send sound to the state targets', !!d.config.osc_state, function (v) { post({ osc_state: v }, v ? 'Sound goes to the state targets of OSC.' : 'Sound no longer goes to the state targets.'); },
          'To the devices listed under OSC, "Send state back", while that is on. Under /nxlx/sound/: the level and the beat up to 20 times a second, the bands at most 5.'));
        body.appendChild(toggle('soundoscrender', 'Send sound to the render nodes', !!d.config.osc_render, function (v) { post({ osc_render: v }, v ? 'Sound goes to the render nodes.' : 'Sound no longer goes to the render nodes.'); },
          'To the render nodes listed under Render nodes, on this node\'s own network only.'));
        var lk = d.link || {};
        body.appendChild(toggle('soundlink', 'Follow Ableton Link', !!lk.on, function (v) {
          api('POST', '/api/tempo/link', { on: v }).then(function (r) {
            if (!r.ok) say(ndiSentence(r.data.error || 'could not change it'), true);
            else say(v ? 'The node follows an Ableton Link session when there is one.' : 'The node no longer follows Ableton Link.');
            refresh();
          });
        }, d.remote ? 'Through remote support it can be switched off, never on.' : 'Off by default. The node only follows: it takes the tempo and the beat and never sets them. It joins only when another program is in a session.'));
        var left = (d.osc && d.osc.left_out) || [];
        if ((d.config.osc_state || d.config.osc_render) && left.length) {
          body.appendChild(h('div', { class: 'hint warn', id: 'soundoscleft', text: 'Not sent to: ' + left.map(function (x) { return x.name + ' (' + x.why + ')'; }).join('; ') + '.' }));
        }
        body.appendChild(soundAdvanced(d));
        body.appendChild(h('div', { class: 'hint', id: 'soundvocoder', text: 'The values are not sound. Off the node they go to the paired Owner and Operator devices that open this page (through remote support without the bands) and, when you switch it on, over OSC to the devices you list, on this node\'s own network. The bands leave averaged over 200 ms, at most 5 times a second.' }));
      } else {
        body.appendChild(h('div', { class: 'hint', id: 'soundowner', text: 'The owner chooses the capture device and switches listening on.' }));
      }
      if (d.link) body.appendChild(h('div', { class: 'hint', id: 'soundlinkline', role: 'status', text: linkLine(d.link) }));
      if (!bars || !document.getElementById('soundlevel')) drawMeter(d);
      else showLevels(d.levels);
      drawMap(d);
    }
    function linkLine(l) {
      if (!l.available) return 'Ableton Link is not available on this node.' + (l.on ? ' It stays switched on and starts when it is.' : '');
      if (!l.on) return 'Ableton Link is off.';
      if (l.peers > 0) return 'Ableton Link: following ' + l.peers + (l.peers === 1 ? ' peer' : ' peers') + (l.bpm ? ' at ' + l.bpm + ' BPM.' : '.');
      if (l.why) return 'Ableton Link: ' + ndiSentence(l.why) + '.';
      return l.state === 'joining' ? 'Ableton Link: joining a session.' : 'Ableton Link: on, no peers.';
    }
    // Advanced (decided 2026-10-18): which sources may be chosen, and who may send levels in over OSC.
    function soundAdvanced(d) {
      var box = h('details', { class: 'fieldwrap', id: 'soundadvanced', open: soundAdvOpen || null });
      box.addEventListener('toggle', function () { soundAdvOpen = box.open; });
      box.appendChild(h('summary', { text: 'Advanced: sources and levels sent in' }));
      (d.inputs || []).forEach(function (x) {
        var cb = h('input', { type: 'checkbox', id: 'soundallow' + x.id, checked: x.allowed });
        cb.addEventListener('change', function () {
          var list = d.inputs.filter(function (y) { return y.id === x.id ? cb.checked : y.allowed; }).map(function (y) { return y.id; });
          post({ allowed: list }, cb.checked ? x.name + ' may be chosen.' : x.name + ' may no longer be chosen.');
        });
        box.appendChild(h('label', { class: 'row', for: 'soundallow' + x.id }, cb, h('span', { text: ' Allow: ' + x.name })));
      });
      box.appendChild(h('div', { class: 'hint', id: 'soundallowhint', text: 'Operators switch between the allowed sources. The NDI sound is the one the node plays under an NDI picture. Levels sent in: Max/RNBO or another program sends /nxlx/sound/in/level, /db, /envelope, /beat, /bpm and /bands to the node\'s OSC port; they are taken from the render nodes and from the addresses below, and from nobody else.' }));
      d.config.in_hosts.forEach(function (a) {
        box.appendChild(h('div', { class: 'row' }, h('span', { class: 'addr grow', text: a }), h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + a, onclick: function () {
          post({ in_hosts: d.config.in_hosts.filter(function (b) { return b !== a; }) }, a + ' removed.');
        } })));
      });
      var host = h('input', { class: 'text-input mono', id: 'soundinhost', placeholder: '192.168.1.40', autocomplete: 'off', maxlength: 15 });
      box.appendChild(labelled('Also take levels from', host, 'An IPv4 address on this node\'s own network.'));
      box.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn', id: 'soundinhostadd', text: 'Add', onclick: function () {
        post({ in_hosts: d.config.in_hosts.concat([host.value.trim()]) }, 'Added.');
      } })));
      return box;
    }
    function drawMap(d) {
      document.getElementById('soundslow').textContent = d.slow;
      mapBody.textContent = '';
      var m = d.config.map;
      soundMapForm = soundMapForm || { input: m.input, source: m.source, rest: String(m.rest), depth: String(m.depth), smooth: String(m.smooth) };
      mapBody.appendChild(toggle('soundmapon', 'Move a shader input with the sound', !!m.on, function (v) {
        api('POST', '/api/sound/map', { on: v }).then(function (r) { if (!r.ok) return say(ndiSentence(r.data.error || 'could not change it'), true); say(v ? 'The shader input follows the sound now.' : 'The shader input no longer follows the sound.'); draw(r.data); });
      }));
      var inputs = (d.shader && d.shader.inputs) || [];
      var inp = h('select', { class: 'text-input', id: 'soundmapinput' }, [h('option', { value: '', text: inputs.length ? 'Choose an input' : 'No shader with a number input is on the screen' })].concat(
        inputs.map(function (i) { return h('option', { value: i.name, text: i.label + ' (' + i.min + ' to ' + i.max + ')', selected: i.name === soundMapForm.input }); })));
      if (soundMapForm.input && !inputs.some(function (i) { return i.name === soundMapForm.input; })) inp.appendChild(h('option', { value: soundMapForm.input, text: soundMapForm.input, selected: true }));
      inp.addEventListener('change', function () { soundMapForm.input = inp.value; });
      var src = h('select', { class: 'text-input', id: 'soundmapsource' }, SOUND_SOURCES.concat((d.bands || []).map(function (b) { return ['band' + b.n, 'The ' + b.name + ' band']; })).map(function (x) {
        return h('option', { value: x[0], text: x[1], selected: x[0] === soundMapForm.source });
      }));
      src.addEventListener('change', function () { soundMapForm.source = src.value; });
      function num(id, key, label, hint) {
        var el = h('input', { class: 'text-input mono', id: id, inputmode: 'decimal', value: soundMapForm[key], autocomplete: 'off' });
        el.addEventListener('input', function () { soundMapForm[key] = el.value; });
        return labelled(label, el, hint);
      }
      var err = h('div', { class: 'msg inmsg', id: 'soundmaperr', role: 'status' });
      mapBody.appendChild(labelled('Input of the shader on the screen', inp, d.shader ? 'Of ' + d.shader.id + '. The same name is moved on any shader that has it.' : 'Play a shader to choose one of its inputs.'));
      mapBody.appendChild(labelled('Follows', src));
      mapBody.appendChild(num('soundmaprest', 'rest', 'Where it rests', '0 to 1 of the input\'s range, with no sound.'));
      mapBody.appendChild(num('soundmapdepth', 'depth', 'Depth', '-1 to 1: how far the sound moves it, and which way.'));
      mapBody.appendChild(num('soundmapsmooth', 'smooth', 'Smoothing (seconds)', '0.05 to 10. Longer is calmer. Under 0.2 lets a beat show.'));
      mapBody.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'soundmapsave', text: 'Save', onclick: function () {
        var body2 = { input: soundMapForm.input, source: soundMapForm.source, rest: parseFloat(soundMapForm.rest), depth: parseFloat(soundMapForm.depth), smooth: parseFloat(soundMapForm.smooth) };
        api('POST', '/api/sound/map', body2).then(function (r) {
          if (!r.ok) return sayAt(err, ndiSentence(r.data.error || 'could not save it'), true);
          soundMapForm = null; sayAt(err, 'Saved.'); draw(r.data);
        });
      } })));
      mapBody.appendChild(err);
      var ms = d.map_state || {};
      if (m.on) mapBody.appendChild(h('div', { class: 'hint', id: 'soundmapstate', role: 'status', text: !d.config.on ? 'Listening is off, so the input rests.' : (ms.what || 'Waiting for the sound.') + (typeof ms.value === 'number' ? ': ' + ms.value.toFixed(3) : '') }));
    }
    var first = true;
    function refresh() {
      clearTimeout(soundTimer);
      api('GET', '/api/sound').then(function (r) {
        if (!document.getElementById('soundcard')) return;
        soundTimer = setTimeout(refresh, 3000);
        if (!r.ok) { if (first) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'soundmsg', text: ndiSentence(r.data.error || 'not available') })); } return; }
        var a = document.activeElement;
        if (a && (mapCard.contains(a) || card.contains(a)) && /^(INPUT|SELECT)$/.test(a.tagName)) { showLevels(r.data.levels); return; }   // never redraw a form under a finger
        draw(r.data);
        if (first) meterLoop();
        first = false;
      });
    }
    refresh();
    return [card, mapCard];
  }
  function renderCards(full) {
    var body = h('div', { class: 'list sp', id: 'renderbody' }, h('div', { class: 'hint', text: 'Looking...' }));
    var card = h('div', { class: 'card', id: 'rendercard' }, h('h2', { text: 'Render nodes' }),
      h('div', { class: 'hint', id: 'renderwhat', text: 'A render node is a laptop or a GPU computer running Max/Jitter or another tool. The node sends it OSC cues and can show its NDI picture. If its picture goes, the node goes back to what played before. Nothing the room needs lives only on a render node.' }), body);
    var sendCard = h('div', { class: 'card', id: 'rendersendcard' }, h('h2', { text: 'Send a cue' }), h('div', { class: 'list sp', id: 'rendersendbody' }));
    var sendState = { node: '', address: '', args: [], show: false };
    function draw(d) {
      body.textContent = '';
      if (d.back) body.appendChild(h('div', { class: 'hint warn', id: 'renderback', role: 'status', text: 'Went back from ' + d.back.node + '\'s picture ' + renderAgo(d.back.ago) + ': ' + d.back.why + '; ' + d.back.to + '.' }));
      if (!d.nodes.length) body.appendChild(h('div', { class: 'empty', id: 'renderempty', text: 'No render nodes yet.' + (full ? ' Add one below: its name, its address on this network and its OSC port.' : ' The owner adds them.') }));
      d.nodes.forEach(function (n) {
        var s = renderState(n);
        body.appendChild(listRow({ cls: 'render-entry', data: n.id, name: n.name, key: 'render-' + n.id, redraw: function () { draw(d); },
          sub: [full && n.host ? n.host + ' : ' + n.port : '', n.ndi_name ? 'NDI: ' + n.ndi_name : '', n.profile !== 'generic' && d.profiles[n.profile] ? d.profiles[n.profile].name : ''].filter(Boolean).join(' · '),
          state: h('div', { class: 'state' }, h('span', { class: 'chip chip-' + s.chip, text: CHIPS[s.chip] || '' }), ' ', h('span', { text: s.text })),
          note: n.last_address ? 'Last cue: ' + n.last_address + (n.last_sent_ago != null ? ', sent ' + renderAgo(n.last_sent_ago) : '') : null,
          more: full ? [h('button', { class: 'btn', text: n.still ? 'Never count a still picture as gone' : 'A still picture counts as gone after ' + d.still.default + ' s',
            onclick: function () { act('POST', '/api/render', { update: { id: n.id, still: n.still ? 0 : d.still.default } }, function (data) { draw(data); }); } }),
            h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + n.name, onclick: function (e) {
              confirmRow('Remove ' + n.name + '? Pads that cue it will say it is gone.', 'Remove', 'Keep it', function () {
                act('POST', '/api/render', { remove: { id: n.id } }, function (data) { moreOpen = null; draw(data); say(n.name + ' is removed.'); });
              }, e.currentTarget);
            } })] : null }));
      });
      body.appendChild(h('div', { class: 'hint', id: 'renderudp', text: d.sent_words + '.' }));
      drawSend(d);
      if (!full || d.nodes.length >= d.max) return;
      body.appendChild(addBlock('render', 'a render node', !d.nodes.length, function (cancel) {
        var name = h('input', { class: 'text-input', id: 'rendername', placeholder: 'Max on the MacBook', maxlength: 32, value: renderForm.name });
        var host = h('input', { class: 'text-input mono', id: 'renderhost', placeholder: '192.168.1.40 or render-mac.local', value: renderForm.host, autocomplete: 'off' });
        var port = h('input', { class: 'text-input mono', id: 'renderport', inputmode: 'numeric', value: renderForm.port });
        var prof = h('select', { class: 'text-input', id: 'renderprofile' }, [h('option', { value: 'generic', text: 'Any tool: I type the OSC addresses' })].concat(
          Object.keys(d.profiles).map(function (k) { return h('option', { value: k, text: d.profiles[k].name, selected: renderForm.profile === k }); })));
        var src = h('select', { class: 'text-input', id: 'renderndi' }, h('option', { value: '', text: 'No picture (cues only)' }));
        var err = h('div', { class: 'msg inmsg', id: 'rendererr', role: 'alert' });
        name.addEventListener('input', function () { renderForm.name = name.value; });
        host.addEventListener('input', function () { renderForm.host = host.value; });
        port.addEventListener('input', function () { renderForm.port = port.value; });
        prof.addEventListener('change', function () { renderForm.profile = prof.value; if (d.profiles[prof.value] && d.profiles[prof.value].port) { port.value = renderForm.port = String(d.profiles[prof.value].port); } });
        src.addEventListener('change', function () { renderForm.ndi = src.value; });
        if (moduleOn('inputs-ndi')) api('GET', '/api/ndi').then(function (r) {
          if (!r.ok || !src.isConnected) return;
          var seen = {};
          (r.data.sources || []).concat(r.data.allowed || []).forEach(function (x) {
            if (seen[x.id] || x.twins) return;
            seen[x.id] = true;
            src.appendChild(h('option', { value: x.id, text: x.name + ' (' + x.from + ')', selected: renderForm.ndi === x.id }));
          });
        });
        return h('div', { class: 'addform', id: 'renderform' }, h('div', { class: 'field', text: 'Add a render node' }),
          labelled('Name', name), labelled('Address', host, 'An IPv4 address on this node\'s own network, or the machine\'s .local name. Never an address outside the building.'),
          labelled('OSC port', port, 'The port the tool listens on: 1024 or higher.'), labelled('Tool', prof),
          labelled('Its NDI picture', src, moduleOn('inputs-ndi') ? 'Chosen from the NDI senders the node sees, the way a pad\'s source is.' : 'Turn on NDI input to choose a picture.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: 'renderadd', text: 'Add', onclick: function () {
              var node = { name: renderForm.name, host: renderForm.host.trim(), port: parseInt(renderForm.port, 10) };
              if (renderForm.ndi) node.ndi = renderForm.ndi;
              if (renderForm.profile !== 'generic') node.profile = renderForm.profile;
              api('POST', '/api/render', { add: node }).then(function (r) {
                if (!r.ok) return sayAt(err, r.data.error || 'Could not add the render node.', true);
                renderForm = { name: '', host: '', port: '7400', ndi: '', profile: 'max' }; addOpen.render = false; draw(r.data); say('Render node added.');
              });
            } }),
            cancel ? h('button', { class: 'btn grow', id: 'rendercancel', text: 'Cancel', onclick: cancel }) : null),
          err);
      }, function () { draw(d); }));
    }
    function drawSend(d) {
      var box = sendCard.querySelector('#rendersendbody');
      box.textContent = '';
      sendCard.hidden = !d.nodes.length || !canOp();
      if (sendCard.hidden) return;
      if (!d.nodes.some(function (n) { return n.id === sendState.node; })) sendState.node = d.nodes[0].id;
      var node = d.nodes.filter(function (n) { return n.id === sendState.node; })[0];
      var pick = h('select', { class: 'text-input', id: 'rendersendnode', 'aria-label': 'Render node' },
        d.nodes.map(function (n) { return h('option', { value: n.id, text: n.name, selected: n.id === sendState.node }); }));
      pick.addEventListener('change', function () { sendState.node = pick.value; drawSend(d); });
      var addr = h('input', { class: 'text-input mono', id: 'rendersendaddress', placeholder: '/nxlx/scene', value: sendState.address, maxlength: 128 });
      addr.addEventListener('input', function () { sendState.address = addr.value; });
      var show = h('input', { type: 'checkbox', id: 'rendersendshow', checked: sendState.show, disabled: !node.ndi });
      show.addEventListener('change', function () { sendState.show = show.checked; });
      var err = h('div', { class: 'msg inmsg', id: 'rendersenderr', role: 'status' });
      var template = profilePick(d.profiles, node.profile, function (a, args) { sendState.address = a; sendState.args = args; drawSend(d); }, 'rendersend');
      box.appendChild(h('div', { class: 'addform' }, labelled('Node', pick), template ? labelled('Cue', template) : null,
        labelled('OSC address', addr), argRows(sendState.args, d.max_args, 'rendersend'),
        h('label', { class: 'row', for: 'rendersendshow' }, show, h('span', { text: node.ndi ? ' Then show ' + node.name + '\'s NDI picture' : ' No NDI picture is chosen for ' + node.name })),
        h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'rendersend', text: 'Send', onclick: function () {
          var args = argsOut(sendState.args);
          if (typeof args === 'string') return sayAt(err, args, true);
          var cue = { node: sendState.node, show: !!(sendState.show && node.ndi) };
          if (sendState.address) { cue.address = sendState.address.trim(); cue.args = args; }
          api('POST', '/api/render/cue', cue).then(function (r) {
            if (!r.ok) return sayAt(err, r.data.error || 'The cue was not sent.', true);
            sayAt(err, (r.data.sent ? 'Sent to ' + r.data.node + ' (OSC has no reply: the node cannot tell whether it was taken).' : '') + (r.data.shown ? ' Showing its picture.' : ''));
            load();
          });
        } })), err));
    }
    function load() {
      api('GET', '/api/render').then(function (r) {
        if (!document.getElementById('rendercard')) return;
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'rendermsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
        draw(r.data);
      });
    }
    load();
    return [card, sendCard];
  }
  // ---- NDI input (mctl/ndi.py, D62). NDI's terms: the mark with its sign on first use, the trademark sentence and a
  // link to ndi.video beside the place a source is chosen. The runtime is not part of the box; when it is missing
  // the page says so and how to get it, with the list and the address form still here.
  var NDI_MARK = 'NDI® is a registered trademark of Vizrt NDI AB.';
  // ---- The NDI discovery server on this box (mctl/ndiscovery.py, D85). The Owner's page: what is listening, which of
  // the box's networks it listens on, the port, and the one line to give to senders and receivers. NDI's program is
  // not part of the box; the page says how it gets here, and what a discovery server is not.
  var ndiscTimer = null, ndiscForm = null;
  var NDISC_NOTE = 'This is NDI\'s own closed program, listening on the network. The node runs it under an account of its own that cannot reach the node\'s settings, PIN, clips or controls, and cannot reach the internet. A discovery server is not a password: anything that can reach it can register with it and ask it who is there. Use it on a network you control. The program comes from your copy of NDI\'s SDK or Discovery Server download, under NDI\'s licence; it is never part of nxlx.mastercontrol and the node never downloads it.';
  function ndiscCards() {
    var NAMES = { wired: 'The wired network', wifi: 'The Wi-Fi', all: 'All the node\'s networks' };
    var state = h('div', { class: 'list sp', id: 'ndiscbody' }, h('div', { class: 'hint', text: 'Looking...' }));
    var setBody = h('div', { class: 'list sp', id: 'ndiscsetbody' }), ownBody = h('div', { class: 'list sp', id: 'ndiscownbody' });
    var card = h('div', { class: 'card', id: 'ndisccard' }, h('h2', { text: 'The discovery server this node runs' }),
      h('div', { class: 'hint', id: 'ndiscwhat', text: 'This runs a discovery server on this node, for senders and receivers to register with. That is one half. The other half is whether this node\'s own NDI input asks it: shown below.' }), state, ownBody);
    var setCard = h('div', { class: 'card', id: 'ndiscsetcard' }, h('h2', { text: 'Where it listens' }), setBody);
    var noteCard = h('div', { class: 'card', id: 'ndiscnotecard' }, h('h2', { text: 'What this is' }), h('div', { class: 'hint', id: 'ndiscnote', text: NDISC_NOTE }),
      h('div', { class: 'hint', id: 'ndiscmark' }, NDI_MARK + ' About NDI: ', ndiLink('https://ndi.video/', 'ndi.video'), '.'));
    function addressOf(d, net) {
      if (net === 'all') return d.addresses.length ? d.addresses.map(function (a) { return a.address; }).join(', ') : '';
      var want = net === 'wired' ? /^(eth|en)/ : /^wl/;
      var row = d.addresses.filter(function (a) { return want.test(a.interface); })[0];
      return row ? row.address : '';
    }
    function drawState(d) {
      state.textContent = '';
      if (d.setup === false) {
        state.appendChild(h('div', { class: 'hint warn', id: 'ndiscnotsetup' },
          h('div', { text: 'The discovery server is not set up on this node, so nothing listens. NDI\'s program is not part of nxlx.mastercontrol and cannot be added from a phone. Someone with a keyboard or SSH on the node does this once:' }),
          h('div', {}, '1. Get the NDI SDK for Linux, or NDI\'s Discovery Server for Linux, from ', ndiLink(d.install.get, 'ndi.video'), ' (it asks you to agree to NDI\'s licence) and unpack it on the node or a USB stick.'),
          h('div', { text: '2. Run this at the node, with the folder you unpacked:' }),
          h('div', { class: 'addr', id: 'ndisccommand', text: d.install.command }),
          h('div', { text: 'It prints the program\'s sha256 so you can compare it with your copy. Then come back to this page.' })));
        return;
      }
      if (!d.supervisor) { state.appendChild(h('div', { class: 'hint warn', id: 'ndiscdown', text: 'The discovery server\'s service (nxlx-ndi-discovery) is not running on this node, so nothing listens. Restarting the node usually brings it back.' })); return; }
      if (!d.installed) {
        state.appendChild(h('div', { class: 'hint warn', id: 'ndiscmissing' }, h('div', { text: ndiSentence(d.problem || 'NDI\'s program is not on this node yet') + ' Someone with a keyboard or SSH on the node runs:' }),
          h('div', { class: 'addr', id: 'ndisccommand', text: d.install.command })));
        return;
      }
      var line = d.state === 'running' && d.listening ? 'Running: listening on ' + d.listening.address + ', port ' + d.listening.port + (d.seconds >= 60 ? ', for ' + Math.floor(d.seconds / 60) + ' min' : '') + '.'
        : d.state === 'failed' ? 'It stopped: ' + ndiSentence(d.message || 'the program ended') + ' The node is starting it again' + (d.restarts ? ' (' + plural(d.restarts, 'try', 'tries') + ' so far)' : '') + '.'
          : !d.bind ? NAMES[d.network] + ' has no address now, so the server is stopped. It starts by itself when that network is back; it does not move to another network.'
            : 'Starting...';
      state.appendChild(h('div', { class: 'hint' + (d.state === 'running' ? '' : ' warn'), id: 'ndiscstate', role: 'status', text: line }));
      if (d.last) state.appendChild(h('div', { class: 'hint', id: 'ndisclast', text: 'NDI\'s program last said: ' + d.last }));
      if (d.tell) {
        var tell = h('input', { class: 'text-input mono', id: 'ndisctell', readonly: true, value: d.tell, 'aria-label': 'This discovery server\'s address' });
        state.appendChild(h('div', { class: 'fieldwrap', id: 'ndisctellwrap' }, h('div', { class: 'field', id: 'ndisctellline', text: 'Senders and receivers on this network should use discovery server ' + d.tell }),
          h('div', { class: 'row' }, tell, h('button', { class: 'btn', id: 'ndisccopy', text: 'Copy', onclick: function () {
            tell.select();
            (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(d.tell) : Promise.reject()).then(function () { say('Copied.'); }, function () { say('Select the address and copy it.'); });
          } })),
          h('div', { class: 'hint', text: 'In NDI Access Manager on a computer: Advanced, Discovery Servers. A sender given a discovery server stops announcing itself on the local network.' })));
      }
    }
    // The other half (NDI input, "Use this box's own discovery server"): said here with the same switch, and whether
    // the two fit. The switch is NDI input's (POST /api/ndi), so it is here only while NDI input is on.
    function drawOwn(d) {
      var runs = d.module && d.state === 'running' && !!d.listening;
      ownBody.textContent = '';
      if (!moduleOn('inputs-ndi')) { ownBody.appendChild(h('div', { class: 'hint', id: 'ndiscownline', role: 'status', text: 'NDI input is switched off on this node, so this node itself asks no discovery server. Other machines can still use this one.' })); return; }
      ownBody.appendChild(toggle('ndiscown', 'This node\'s own NDI input asks this server', !!d.own, function (v, sw) {
        api('POST', '/api/ndi', { action: 'own_discovery', on: v }).then(function (r) {
          if (!r.ok) { sw.setAttribute('aria-checked', v ? 'false' : 'true'); return say(ndiSentence(r.data.error || 'could not change it'), true); }
          say(v ? 'This node now also asks its own discovery server, while that is switched on.' : 'This node no longer asks its own discovery server.'); refresh();
        });
      }, 'The same switch as "Use this node\'s own discovery server" on NDI input.'));
      ownBody.appendChild(h('div', { class: 'hint' + (d.own !== runs ? ' warn' : ''), id: 'ndiscownline', role: 'status', text: d.own && runs ? 'This node\'s NDI input asks this server. The two fit.'
        : d.own ? 'This node\'s NDI input is set to ask this server, but the server is not running now, so there is nothing to ask.'
          : runs ? 'This node\'s NDI input does not ask this server. Senders that registered with it are found by this node only if they also announce themselves on the local network, and a sender given a discovery server stops doing that.'
            : 'This node\'s NDI input does not ask this server, and the server is not running. The two fit.' }));
    }
    function drawSet(d) {
      setBody.textContent = '';
      ndiscForm = ndiscForm || { network: d.network, port: String(d.port) };
      var net = h('select', { class: 'text-input', id: 'ndiscnetwork' }, d.networks.map(function (n) {
        var a = addressOf(d, n);
        return h('option', { value: n, selected: n === ndiscForm.network, text: NAMES[n] + (n === 'all' ? '' : a ? ' (' + a + ')' : ' (no address now)') });
      }));
      var port = h('input', { class: 'text-input mono', id: 'ndiscport', inputmode: 'numeric', maxlength: 5, autocomplete: 'off', value: ndiscForm.port });
      var err = h('div', { class: 'msg inmsg', id: 'ndiscerr', role: 'alert' });
      net.addEventListener('change', function () { ndiscForm.network = net.value; warn(); });
      port.addEventListener('input', function () { ndiscForm.port = port.value; });
      var all = h('div', { class: 'hint warn', id: 'ndiscallwarn', text: 'All the node\'s networks: the server is then reachable from every network the node is on, the Wi-Fi and a hotspot included.' });
      function warn() { all.hidden = net.value !== 'all'; }
      warn();
      setBody.appendChild(labelled('Network', net, 'The server listens on this network\'s address only. If that address changes (a new lease), the node starts the server again on the new one and the line above changes: senders and receivers must then be given the new address, so a fixed address for the node is better.'));
      setBody.appendChild(all);
      setBody.appendChild(labelled('Port', port, 'NDI\'s own is ' + d.default_port + '. Change it only if something else needs that port. ' + d.min_port + ' to ' + d.max_port + '.'));
      setBody.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'ndiscsave', text: 'Save', onclick: function () {
        var n = /^[0-9]{1,5}$/.test(ndiscForm.port.trim()) ? parseInt(ndiscForm.port.trim(), 10) : -1;
        api('POST', '/api/ndi/discovery', { network: ndiscForm.network, port: n }).then(function (r) {
          if (!r.ok) return sayAt(err, ndiSentence(r.data.error || 'could not save it'), true);
          ndiscForm = null; drawSet(r.data); drawState(r.data); drawOwn(r.data); say('Saved. The server starts again where you set it.');
        });
      } })));
      setBody.appendChild(err);
    }
    var first = true, drawn = '', halved = '';
    function refresh() {
      clearTimeout(ndiscTimer);
      api('GET', '/api/ndi/discovery').then(function (r) {
        if (!document.getElementById('ndisccard')) return;
        ndiscTimer = setTimeout(refresh, 3000);
        if (!r.ok) { if (first) { state.textContent = ''; state.appendChild(h('div', { class: 'hint', id: 'ndiscmsg', text: ndiSentence(r.data.error || 'not available') })); } return; }
        var now = JSON.stringify([r.data.setup, r.data.supervisor, r.data.installed, r.data.state, r.data.message, r.data.last, r.data.listening, r.data.tell, r.data.bind, r.data.restarts, Math.floor(r.data.seconds / 60)]);
        if (now !== drawn) { drawn = now; drawState(r.data); }
        var half = JSON.stringify([r.data.own, r.data.module, r.data.state, !!r.data.listening, moduleOn('inputs-ndi')]);      // the switch is drawn again only when it changed (D59)
        if (half !== halved) { halved = half; drawOwn(r.data); }
        if (first) { ndiscForm = null; drawSet(r.data); }
        first = false;
      });
    }
    refresh();
    return [card, setCard, noteCard];
  }
  var ndiForm = { address: '' }, ndiTimer = null, ndiBusy = null, ndiWasOn = false;      // ndiBusy: the id of a source being connected to; ndiWasOn: a source was on the screen when the switch was asked
  function ndiLink(url, text) { return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: text }); }
  function ndiSentence(text) { return text ? text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.') : ''; }
  function ndiCards(full) {
    var srcBody = h('div', { class: 'list sp', id: 'ndibody' }, h('div', { class: 'hint', text: 'Looking...' }));
    var addrBody = h('div', { class: 'list sp', id: 'ndiaddrbody' });
    var srcCard = h('div', { class: 'card', id: 'ndicard' }, h('h2', { text: 'Sources on the network' }), srcBody,
      h('div', { class: 'hint', id: 'ndimark' }, NDI_MARK + ' About NDI: ', ndiLink('https://ndi.video/', 'ndi.video'),
        '. Its free tools for a computer: ', ndiLink('https://ndi.video/tools/', 'ndi.video/tools'), '.'));
    // Where sound comes from (D87): three choices of two settings. No sound; the sound each picture's own sender
    // sends; or ONE sound source for every NDI picture (a sender that has sound and no picture, such as a player
    // that sends its sound through NDI by itself). Under them a line that says what is arriving (only its words
    // change), and the delay of the sound against the picture, set by ear.
    var soundBody = h('div', { class: 'list sp', id: 'ndisoundbody' });
    var soundLine = h('div', { class: 'hint', id: 'ndisoundline', role: 'status', text: '' });
    var soundCard = h('div', { class: 'card', id: 'ndisoundcard' }, h('h2', { text: 'Where sound comes from' }), soundBody, soundLine);
    var soundPick = false, soundKey = '';           // soundPick: the picker is open before any source was chosen
    function soundMode(d) { return !d.sound ? 'none' : d.sound_from ? 'one' : 'own'; }
    function soundShape(a) {
      var c = a.counts || {};
      return [a.channels + (a.channels === 1 ? ' channel' : ' channels') + (a.channels > a.played ? ' (the first ' + a.played + ' are played)' : '') + ' at ' + a.rate + ' samples a second',
        'dropped ' + (c.dropped || 0) + (c.refused ? ', could not be read ' + c.refused : '') + (c.silenced ? ', played as silence ' + c.silenced : '')].join(' · ') +
        (a.problem ? ' · ' + ndiSentence(a.problem) : '');
    }
    function soundWords(d) {
      var ss = d.sound_source, p = d.playing, a = p && p.audio;
      if (!d.sound) return 'No sound: NDI pictures are shown without sound.' + (ss ? ' ' + ss.name + ' is kept as the sound source for when sound is on again.' : '');
      if (ss && !(p && p.id === ss.id)) {
        // one sound source for every picture, and it is not the picture on the screen itself
        var who = ss.name + ' at ' + ss.from;
        if (ss.state === 'away') return ss.name + ' is not on the network now; pictures play without sound.';
        if (ss.state === 'restless') return ss.name + ' keeps changing its sound; pictures play without it for now. The node takes its sound again by itself once it has stopped changing.';
        if (ss.state === 'twins') return 'Two senders announce ' + ss.name + ' from one address. The node cannot tell them apart, so it plays neither; pictures play without sound.';
        if (!p) return 'Sound comes from ' + who + '. It is on the network; the node connects to it when an NDI picture plays.';
        if (ss.state !== 'playing') return 'Sound comes from ' + who + '. The node is connecting to it.';
        if (!ss.arriving && !(a && a.arriving)) return ss.name + ' is connected and silent: it sends no sound now' + (a && a.rate ? ', so silence is played until it does.' : '. The picture plays without sound; when its sound starts, the picture is loaded again with it.');
        if (!a || !a.rate) return 'Sound from ' + who + ' is arriving; the picture is being loaded again with it.';
        if (a.silent) return ss.name + ' is connected and silent: sound is arriving from ' + ss.from + ' and there is nothing to hear in it. ' + soundShape(a);
        return 'Sound from ' + who + ': arriving, loudest at ' + a.level_db + ' dB (0 is as loud as it goes) · ' + soundShape(a);
      }
      if (!p) return 'No source is on the screen.';
      if (!a || !a.rate) return 'This source sends no sound' + (a && a.problem ? ' that the node can play (' + a.problem + ')' : '') + '.';
      var what = !a.arriving ? 'No sound has arrived in the last second' : a.silent ? 'Sound is arriving, and it is silent'
        : 'Sound is arriving, loudest at ' + a.level_db + ' dB (0 is as loud as it goes)';
      return what + ' · ' + soundShape(a);
    }
    function delayWords(ms) { return ms > 0 ? ms + ' ms later' : ms < 0 ? (-ms) + ' ms earlier' : 'not moved'; }
    function soundSaid(data) { drawn = ''; soundKey = ''; drawSound(data); drawSources(data); drawAllowed(data); soundLine.textContent = soundWords(data); }
    // One road for "this sender is where the sound comes from": the picker here, and "Use for sound" on a sender's row.
    function useForSound(src, d) {
      var wasOff = !d.sound;
      api('POST', '/api/ndi', { action: 'sound_from', id: src.id }).then(function (r) {
        if (!r.ok) return say(ndiSentence(r.data.error || 'could not change it'), true);
        soundPick = false;
        say('Sound for every NDI picture now comes from ' + src.name + '.' + (wasOff ? ' Sound was off: choosing a sound source switched it on.' : ''));
        soundSaid(r.data);
      });
    }
    function soundKeyOf(d) {
      return JSON.stringify([d.sound, d.sound_from, d.sound_delay_ms, soundPick, (d.sources || []).map(function (x) { return [x.id, !!x.twins, !!x.sound_only]; })]);
    }
    function drawSound(d) {
      soundKey = soundKeyOf(d);
      soundBody.textContent = '';
      var mode = soundMode(d), ss = d.sound_source;
      var hint = 'Sound from NDI is new, so it is off until you choose it. On the test node it was measured and not listened to: with a picture from one sender and sound from another, the samples left the node\'s sound device at the right rate and the player\'s clocks for picture and sound stayed within 40 ms of each other. Nobody has yet confirmed by ear that sound and picture are in step. It is played through the node\'s own sound output, with its volume and mute. NDI\'s reference level comes out ' +
        d.headroom_db + ' dB below full scale, so a sender at that level sounds quieter than a clip.';
      var names = { none: 'No sound', own: 'The source on the screen', one: 'One sound source for every NDI picture' };
      if (!full) {
        soundBody.appendChild(h('div', { class: 'hint', id: 'ndisoundstate', text: 'Chosen by the owner: ' + names[mode] + (mode === 'one' && ss ? ' (' + ss.name + ')' : '') + '. ' + hint }));
        return;
      }
      var post = function (body, words) {
        api('POST', '/api/ndi', body).then(function (r) {
          if (!r.ok) { drawSound(d); return say(ndiSentence(r.data.error || 'could not change it'), true); }
          soundPick = false; say(words); soundSaid(r.data);
        });
      };
      var choose = { none: function () { post({ action: 'sound', on: false }, 'Sound is off.' + (d.sound_from && ss ? ' ' + ss.name + ' is kept as the sound source.' : '')); },
        own: function () { post({ action: 'sound_from', id: '' }, 'Each NDI picture now plays its own sender\'s sound.'); },
        one: function () {
          if (d.sound_from && ss) return post({ action: 'sound', on: true }, 'Sound for every NDI picture comes from ' + ss.name + ' again.');
          soundPick = true; drawSound(d);              // nothing is saved until a source is chosen below
        } };
      var shown = soundPick ? 'one' : mode;
      soundBody.appendChild(h('div', { class: 'list', id: 'ndisoundmode', role: 'radiogroup', 'aria-label': 'Where sound comes from' },
        [['none', 'Pictures only.'], ['own', 'Each NDI picture plays the sound its own sender sends with it.'],
          ['one', 'For sound that comes from another sender than the picture: a player that sends its sound through NDI by itself, with the picture from a screen capture.']].map(function (c) {
          // the name on the button, what it means under it in the page's own hint type (never smaller: the Signal rule)
          return h('div', { class: 'fieldwrap soundchoicewrap' },
            h('button', { class: 'btn soundchoice' + (shown === c[0] ? ' on' : ''), id: 'ndisound' + c[0], role: 'radio', 'aria-checked': shown === c[0] ? 'true' : 'false',
              'aria-describedby': 'ndisound' + c[0] + 'hint', text: names[c[0]], onclick: function () { if (shown !== c[0] || soundPick) choose[c[0]](); } }),
            h('div', { class: 'hint', id: 'ndisound' + c[0] + 'hint', text: c[1] }));
        })));
      if (shown === 'one') {
        var listed = (d.sources || []).filter(function (x) { return !x.twins; }), here = listed.some(function (x) { return x.id === d.sound_from; });
        var pick = h('select', { class: 'text-input', id: 'ndisoundpick', 'aria-label': 'The sound source' },
          (ss && !here ? [h('option', { value: '', selected: true, disabled: true, text: ss.name + ' (not on the network now)' })] : !d.sound_from ? [h('option', { value: '', selected: true, disabled: true, text: listed.length ? 'Choose a sender...' : 'No sender is on the network now' })] : [])
            .concat(listed.map(function (x) { return h('option', { value: x.id, selected: x.id === d.sound_from, text: x.name + ' (' + x.from + ')' + (x.sound_only ? ' · sound only' : '') }); })));
        pick.addEventListener('change', function () {
          var src = listed.filter(function (x) { return x.id === pick.value; })[0];
          if (src && src.id !== d.sound_from) useForSound(src, d);
        });
        soundBody.appendChild(labelled('The sound source', pick, 'One of the senders on the network now. Its sound is played under every NDI picture, whichever sender the picture comes from. It joins "Sources that pads may hold" on this page, where it can be removed once another is chosen here.'));
      }
      // The delay belongs to this mode alone: picture and sound of ONE sender have one clock and are never moved. The
      // number is kept by the box while another mode is chosen.
      if (d.sound && d.sound_from && shown === 'one') {
        var range = d.sound_delay_range || [-250, 500], val = h('span', { class: 'k', id: 'ndisounddelayval', text: delayWords(d.sound_delay_ms || 0) });
        var bar = h('input', { id: 'ndisounddelay', type: 'range', min: range[0], max: range[1], step: 10, value: d.sound_delay_ms || 0 });
        bar.addEventListener('input', function () { val.textContent = delayWords(+bar.value); });
        bar.addEventListener('change', function () {
          var ms = +bar.value;
          api('POST', '/api/ndi', { action: 'sound_delay', ms: ms }).then(function (r) {
            if (!r.ok) { bar.value = d.sound_delay_ms || 0; val.textContent = delayWords(+bar.value); return say(ndiSentence(r.data.error || 'could not change it'), true); }
            d.sound_delay_ms = r.data.sound_delay_ms; soundKey = soundKeyOf(r.data);
            say(ms ? 'The sound of an NDI picture now comes ' + delayWords(ms) + '.' : 'The sound of an NDI picture is not moved.');
          });
        });
        soundBody.appendChild(h('div', { class: 'fieldwrap', id: 'ndisounddelaywrap' }, h('label', { class: 'field', for: 'ndisounddelay' }, 'Sound against picture: ', val), bar,
          h('div', { class: 'hint', id: 'ndisounddelayhint', text: 'Picture and sound come from two senders and may be out of step; set the delay by ear.' }),
          h('div', { class: 'hint', text: 'To the right the sound comes later, to the left earlier. A change is heard at once under an NDI picture that plays with this sound. It applies only while one sound source is chosen for every NDI picture: a picture that plays its own sender\'s sound is never moved, and neither is a clip.' })));
      }
      soundBody.appendChild(h('div', { class: 'hint', id: 'ndisoundhint', text: hint }));
    }
    var addrCard = h('div', { class: 'card', id: 'ndiaddrcard' }, h('h2', { text: 'Addresses to ask' }),
      h('div', { class: 'hint', text: 'Senders are found by themselves on most networks. Where they are not (some Wi-Fi, a sender on another part of the network), add the sending computer\'s address here.' }), addrBody);
    var LICENCE = 'NDI\'s licence may not cover a node like this one. Its free licence is for ordinary computers, and it names small devices built for one job, running Linux, among what it does not cover. Whoever owns this node must read the licence that comes with the NDI SDK and decide, and ask NDI if in doubt. This is not legal advice.';
    function notice(d) {
      // A box where nobody ran the one command: there is no helper and nothing of NDI runs here. Said as that, with the command.
      if (d.setup === false) return h('div', { class: 'hint warn', id: 'ndiruntime' },
        h('div', { id: 'ndinotsetup', text: 'NDI is not set up on this node, so no source can be found or shown. Nothing of NDI is installed or running here until someone sets it up.' }),
        h('div', { id: 'ndilicence', text: 'Before anyone does: ' + LICENCE }),
        h('div', { text: 'NDI\'s own program is not part of nxlx.mastercontrol and cannot be added from a phone. Someone with a keyboard or SSH on the node does this once:' }),
        h('div', {}, '1. Get the NDI SDK for Linux from ', ndiLink(d.install.get, 'ndi.video'), ' (it asks you to agree to NDI\'s licence) and unpack it on the node or a USB stick.'),
        h('div', { text: '2. On the node, run this one command. It puts NDI\'s library in place, installs the NDI helper and restarts the panel and the player (the screen goes dark for a moment):' }),
        h('div', { class: 'addr', id: 'ndicommand', text: d.install.command }),
        h('div', { text: 'Then this page lists the senders. The address list below can be filled in meanwhile.' }));
      if (!d.helper) return h('div', { class: 'hint warn', id: 'ndiruntime' }, h('div', { text: 'The NDI helper (nxlx-ndi) is not running on this node, so no source can be found or shown. Restarting the node usually brings it back.' }));
      if (d.runtime.loaded && !d.runtime.problem) return null;
      if (d.runtime.present) return h('div', { class: 'hint warn', id: 'ndiruntime' }, h('div', { text: ndiSentence(d.runtime.problem || 'the NDI runtime is on the node but has not been loaded yet') }));
      return h('div', { class: 'hint warn', id: 'ndiruntime' },
        h('div', { text: 'The NDI runtime is not on this node yet, so no source can be found or shown.' }),
        h('div', { id: 'ndilicence', text: 'Before anyone installs it: ' + LICENCE }),
        h('div', { text: 'It is NDI\'s own program, it is not part of nxlx.mastercontrol, and it cannot be added from a phone. Someone with a keyboard or SSH on the node does this once:' }),
        h('div', {}, '1. Get the NDI SDK for Linux from ', ndiLink(d.install.get, 'ndi.video'), ' (it asks you to agree to NDI\'s licence) and unpack it on the node or a USB stick.'),
        h('div', { text: '2. On the node, run:' }),
        h('div', { class: 'addr', id: 'ndicommand', text: d.install.command }),
        h('div', { text: 'Then this page lists the senders. The address list below can be filled in meanwhile.' }));
    }
    function playLine(p) {
      if (!p) return '';
      var size = p.width ? p.width + ' x ' + p.height + ' at ' + p.fps + ' frames a second' : '';
      var c = p.counts || {};
      var counts = typeof c.shown === 'number' ? 'shown ' + c.shown + ', dropped ' + ((c.dropped || 0) + (c.dropped_by_runtime || 0)) : '';
      var word = ({ playing: 'On the screen', still: 'On the screen, a still picture (the sender has sent nothing new)', ready: 'Starting', connecting: 'Connecting',
        waiting: 'The connection to the sender dropped; waiting for it', changed: 'The source changed size; loading it again' })[p.state] || '';
      return [word, size, counts].filter(Boolean).join(' · ');
    }
    function drawSources(d) {
      srcBody.textContent = '';
      var n = notice(d), playing = d.playing;
      if (n) srcBody.appendChild(n);
      if (d.cut) srcBody.appendChild(h('div', { class: 'hint warn', id: 'ndicut', text: 'More senders are announced on this network than this page lists (' + d.max_sources +
        '). If yours is missing, add its computer\'s address below: senders at those addresses are always listed.' }));
      if (d.notice) srcBody.appendChild(h('div', { class: 'hint warn', id: 'ndinotice', text: ndiSentence(d.notice) }));
      if (d.ended) srcBody.appendChild(h('div', { class: 'hint warn problem', id: 'ndiproblem', text: d.ended.name + ' stopped: ' + ndiSentence(d.ended.message) }));
      if (!d.sources.length && !n) srcBody.appendChild(h('div', { class: 'empty', id: 'ndiempty', text: (d.groups_now && d.groups_now.length ? 'No senders found in ' + (d.groups_now.length === 1 ? 'the group ' : 'the groups ') + d.groups_now.join(', ') + ' yet. A sender must be put in that group in its own program to be found. ' : 'No NDI sources found yet. ') + 'Switch on NDI output in the sending program (Resolume, MadMapper, OBS), on the same network as this node. A new sender takes a few seconds to appear. If it never does, add its address below.' }));
      d.sources.forEach(function (s) {
        var mine = playing && playing.id === s.id && playing.state !== 'refused' && playing.state !== 'stopped';
        // A sender that was asked for a picture and sent sound and none (D87) is labelled "sound only" and offered as
        // the sound source first. Play stays beside it: the label is advice, and a picture sender that was only slow
        // that once is shown by it (the label then goes). The sender the sound comes from says so on its row, and is
        // not offered as a picture: the box refuses that press and touches nothing.
        var only = !!s.sound_only, isSound = d.sound_from === s.id;
        var playBtn = !can('live') ? null : h('button', { class: 'btn' + (only ? ' ndiplayanyway' : ' on pri'), text: ndiBusy === s.id ? 'Connecting...' : 'Play', 'aria-label': 'Play ' + s.name, disabled: !!ndiBusy, onclick: function () {
            if (ndiBusy) return;
            ndiBusy = s.id;                            // one connection at a time, and the button stays off through redraws
            drawSources(d);
            say('Connecting to ' + s.name + '...');
            api('POST', '/api/play', { ndi: s.id }).then(function (r) {
              ndiBusy = null;
              drawn = '';
              say(r.ok ? 'Showing ' + s.name : ndiSentence(r.data.error || 'the source could not be shown'), !r.ok);
              poll(); refresh();
              if (document.getElementById('ndicard')) drawSources(d);
            });
          } });
        var useBtn = only && full ? h('button', { class: 'btn on pri ndiusesound', text: 'Use for sound', 'aria-label': 'Use ' + s.name + ' for sound', onclick: function () { useForSound(s, d); } }) : null;
        srcBody.appendChild(listRow({ cls: 'ndi-entry' + (only ? ' ndi-soundonly' : ''), data: s.id, name: s.name, sub: s.from, key: 'ndi-' + s.id, redraw: function () { drawSources(d); },
          state: mine ? playLine(playing) : only ? h('div', { class: 'state ndionly', text: 'sound only' }) : '',
          note: isSound ? (d.sound ? 'The sound of every NDI picture comes from this sender.' : 'Kept as the sound source; sound is off now.')
            : only ? 'When it was last asked for a picture, this sender sent sound and no picture. ' + (full ? 'It can be where the sound of every NDI picture comes from.' : 'The owner can choose it under "Where sound comes from".') + ' If it does have a picture and was only slow, Play shows it.' : '',
          primary: isSound && d.sound ? null : only ? [useBtn, playBtn].filter(Boolean) : playBtn }));
      });
    }
    function drawAddresses(d) {
      addrBody.textContent = '';
      d.addresses.forEach(function (a) {
        addrBody.appendChild(listRow({ cls: 'ndiaddr-entry', data: a, name: a, key: 'ndiaddr-' + a, redraw: function () { drawAddresses(d); },
          more: full ? [h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + a, onclick: function (e) {
            confirmRow('Remove ' + a + '? The node stops asking it for sources.', 'Remove', 'Keep it', function () {
              act('POST', '/api/ndi', { action: 'remove_address', address: a }, function (data) { moreOpen = null; drawAddresses(data); drawSources(data); say(a + ' is removed.'); });
            }, e.currentTarget);
          } })] : null }));
      });
      if (!full) { if (!d.addresses.length) addrBody.appendChild(h('div', { class: 'empty', id: 'ndiaddrempty', text: 'No addresses added.' })); return; }
      if (d.addresses.length >= d.max_addresses) return;
      addrBody.appendChild(addBlock('ndiaddr', 'an address', !d.addresses.length, function (cancel) {
        var address = h('input', { class: 'text-input mono', id: 'ndiaddress', placeholder: '192.168.1.20', maxlength: 15, inputmode: 'decimal', autocomplete: 'off', value: ndiForm.address });
        var err = h('div', { class: 'msg inmsg', id: 'ndiaddrerr', role: 'alert' });
        address.addEventListener('input', function () { ndiForm.address = address.value; });
        return h('div', { class: 'addform', id: 'ndiaddrform' }, h('div', { class: 'field', text: 'Add an address' }),
          labelled('Address', address, 'The address of the computer that sends, four numbers with dots. Only private networks are taken.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: 'ndiaddradd', text: 'Add', onclick: function () {
              api('POST', '/api/ndi', { action: 'add_address', address: ndiForm.address.trim() }).then(function (r) {
                if (!r.ok) return sayAt(err, ndiSentence(r.data.error || 'could not add the address'), true);
                ndiForm.address = ''; addOpen.ndiaddr = false; drawAddresses(r.data); drawSources(r.data); say('Address added.');
              });
            } }),
            cancel ? h('button', { class: 'btn grow', id: 'ndiaddrcancel', text: 'Cancel', onclick: cancel }) : null),
          err);
      }, function () { drawAddresses(d); }));
    }
    // Which senders this box looks for (D62, 2026-10-11): NDI's own groups and discovery servers, the Owner's to set.
    // They decide what the box LOOKS for; they are not a password, and the page says so beside them.
    var scopeNow = h('div', { class: 'hint', id: 'ndiscopenow', role: 'status' });
    // The other half of "Use this box's own discovery server": the state of the server this box runs (the page NDI
    // discovery server, D85), and whether the two fit. ownSrv is that page's answer: undefined until asked, null when
    // this device may not ask (remote support), and then only on or off is known.
    var ownNow = h('div', { class: 'list sp', id: 'ndiownstate' }), ownSrv, ownDrawn = '';
    function drawOwnState(d) {
      if (!mod('ndi-discovery') || !full || ownSrv === undefined) return;
      var ds = ownSrv, own = !!d.own_discovery, on = ds ? !!ds.module : moduleOn('ndi-discovery');
      var at = ds && on && ds.state === 'running' && ds.listening ? ds.tell || ds.listening.address + ':' + ds.listening.port : '';      // the address to give a sender (never 0.0.0.0 for "all the box's networks")
      var key = JSON.stringify([own, on, at, ds && ds.setup, ds && SYS_STATE.ndisc(ds).text]);
      if (key === ownDrawn) return;          // drawn again only when it changed: it can hold a button (D59)
      ownDrawn = key;
      var miss = ' Senders that registered with it are found by this node only if they also announce themselves on the local network, and a sender given a discovery server stops doing that. Switch this on to ask it.';
      var text = ds && ds.setup === false ? (own ? 'This is on, but no discovery server is set up on this node, so it does nothing.' : 'This node runs no discovery server (none is set up), and this switch is off. The two fit.')
        : !on ? (own ? 'This is on, but this node\'s own discovery server is switched off, so there is nothing to ask.' : 'This node\'s own discovery server is switched off, and this node\'s input does not ask it. The two fit.')
          : ds && !at ? 'This node\'s own discovery server is switched on but not running now (' + SYS_STATE.ndisc(ds).text + ').' + (own ? ' This node\'s input asks it as soon as it runs.' : ' This node\'s input does not ask it.')
            : 'This node\'s own discovery server is ' + (at ? 'running at ' + at : 'switched on (whether it is running is not known from this device)') + (own ? ', and this node\'s input asks it. The two fit.' : ', but this node\'s input does not ask it.' + miss);
      ownNow.textContent = '';
      ownNow.appendChild(h('div', { class: 'hint' + (/The two fit\.$/.test(text) ? '' : ' warn'), id: 'ndiownline', role: 'status', text: text }));
      if (own && !on && ds && ds.setup !== false) ownNow.appendChild(offNotice('ndiownoff', 'ndisc', 'NDI discovery server', function () { ownDrawn = ''; refresh(); }));
    }
    var groupBody = h('div', { class: 'list sp', id: 'ndigroupbody' }), discBody = h('div', { class: 'list sp', id: 'ndidiscbody' });
    var scopeCard = h('div', { class: 'card', id: 'ndiscopecard' }, h('h2', { text: 'Which senders this node looks for' }), scopeNow,
      h('div', { class: 'field', text: 'Groups to look in' }), groupBody,
      h('div', { class: 'field', text: 'Discovery servers this node asks' }), discBody, h('div', { class: 'list sp', id: 'ndiownbody' }), ownNow,
      h('div', { class: 'hint', id: 'ndiscopenote', text: 'Groups and a discovery server decide what this node looks for, and keep the list short and the network in order. They are not a password and they encrypt nothing: a sender that puts itself in the same group, or registers with the same discovery server, is found. For a venue: a group of your own, a discovery server on a machine that is always on, or fixed addresses below. This node also goes on listening for senders that announce themselves on the local network: NDI documents no setting that stops that. So a sender can be found with no discovery server at all, and finding one does not prove that a discovery server is in use.' }));
    function scopeWords(d) {
      var g = d.groups_now && d.groups_now.length ? 'Looking in ' + (d.groups_now.length === 1 ? 'the group ' : 'the groups ') + d.groups_now.join(', ') : 'Looking in NDI\'s default group (Public)';
      var s = d.discovery_now && d.discovery_now.length ? 'asking the discovery ' + (d.discovery_now.length === 1 ? 'server ' : 'servers ') + d.discovery_now.join(', ') + ' and listening on the local network' : 'listening on the local network';
      var wait = JSON.stringify(d.discovery || []) !== JSON.stringify(d.discovery_now || []) ? ' The discovery servers you set are not in force yet.' : '';
      return (d.setup === false || !d.helper || !d.runtime.loaded) ? 'Not looking yet: ' + (d.setup === false ? 'NDI is not set up on this node.' : 'NDI is not running on this node.') : g + ', ' + s + '.' + wait;
    }
    // One list with its add form, for the groups and for the discovery servers: o = { body, items, max, cls, key,
    // field, id, label, hint, placeholder, maxlength, add, remove, what, removed, empty }.
    function drawScopeList(d, o) {
      o.body.textContent = '';
      o.items.forEach(function (a) {
        o.body.appendChild(listRow({ cls: o.cls, data: a, name: a, key: o.key + '-' + a, redraw: function () { drawScope(d); },
          more: full ? [h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + a, onclick: function (e) {
            confirmRow('Remove ' + a + '? ' + o.removed, 'Remove', 'Keep it', function () {
              var body = { action: o.remove }; body[o.field] = a;
              act('POST', '/api/ndi', body, function (data) { moreOpen = null; drawScope(data); drawSources(data); say(a + ' is removed.'); });
            }, e.currentTarget);
          } })] : null }));
      });
      if (!o.items.length) o.body.appendChild(h('div', { class: 'empty', id: o.id + 'empty', text: o.empty }));
      if (!full || o.items.length >= o.max) return;
      o.body.appendChild(addBlock(o.key, o.what, false, function (cancel) {
        var input = h('input', { class: 'text-input', id: o.id, placeholder: o.placeholder, maxlength: o.maxlength, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: ndiForm[o.field] || '' });
        var err = h('div', { class: 'msg inmsg', id: o.id + 'err', role: 'alert' });
        input.addEventListener('input', function () { ndiForm[o.field] = input.value; });
        return h('div', { class: 'addform', id: o.id + 'form' }, labelled(o.label, input, o.hint),
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: o.id + 'add', text: 'Add', onclick: function () {
              var body = { action: o.add }; body[o.field] = o.field === 'group' ? (ndiForm[o.field] || '') : (ndiForm[o.field] || '').trim();
              api('POST', '/api/ndi', body).then(function (r) {
                if (!r.ok) return sayAt(err, ndiSentence(r.data.error || 'could not add it'), true);
                ndiForm[o.field] = ''; addOpen[o.key] = false; drawScope(r.data); drawSources(r.data); say('Added.');
              });
            } }),
            cancel ? h('button', { class: 'btn grow', id: o.id + 'cancel', text: 'Cancel', onclick: cancel }) : null),
          err);
      }, function () { drawScope(d); }));
    }
    function drawScope(d) {
      scopeNow.textContent = scopeWords(d);
      var own = document.getElementById('ndiownbody') || scopeCard.querySelector('#ndiownbody');
      if (own) {
        // "Use this box's own discovery server" (D85): shown where the box has one set up; it follows that server's address.
        own.textContent = '';
        if (mod('ndi-discovery') && full) own.appendChild(toggle('ndiown', 'Use this node\'s own discovery server', !!d.own_discovery, function (v, sw) {
          api('POST', '/api/ndi', { action: 'own_discovery', on: v }).then(function (r) {
            if (!r.ok) { sw.setAttribute('aria-checked', v ? 'false' : 'true'); return say(ndiSentence(r.data.error || 'could not change it'), true); }
            drawScope(r.data); say(v ? 'This node now also asks its own discovery server, while that is switched on.' : 'This node no longer asks its own discovery server.');
          });
        }, 'The node\'s own input then finds the senders that registered with the server this node runs. This switch asks that server; it does not start it.'));
        drawOwnState(d);
      }
      drawScopeList(d, { body: groupBody, items: d.groups || [], max: d.max_groups, cls: 'ndigroup-entry', key: 'ndigroup', field: 'group', id: 'ndigroup', what: 'a group',
        label: 'Group', placeholder: 'Leyline', maxlength: 64, add: 'add_group', remove: 'remove_group', removed: 'The node stops looking in it.',
        hint: 'The name exactly as the sending program has it, capitals included. Letters, digits, spaces, dashes, dots and underscores.',
        empty: 'No group set: the node looks in NDI\'s default group, Public.' });
      drawScopeList(d, { body: discBody, items: d.discovery_saved || d.discovery || [], max: d.max_discovery, cls: 'ndidisc-entry', key: 'ndidisc', field: 'server', id: 'ndidiscovery', what: 'a discovery server',
        label: 'Discovery server', placeholder: '192.168.1.5', maxlength: 21, add: 'add_discovery', remove: 'remove_discovery', removed: 'The node stops asking it.',
        hint: 'The address of the machine that runs NDI\'s Discovery Server, on a private network. Add :port only if it is not ' + (d.discovery_port || 5959) + '. Changing this starts NDI on the node again: a source on the screen stops and is started again by hand.',
        empty: 'No discovery server set.' });
    }
    // The sources pads may hold (D62): an Operator adds one by putting a source that is on the network on a pad; only
    // the Owner takes one off. A pad that holds a removed source says so when pressed.
    var allowedBody = h('div', { class: 'list sp', id: 'ndiallowedbody' });
    var allowedCard = h('div', { class: 'card', id: 'ndiallowedcard' }, h('h2', { text: 'Sources that pads may hold' }),
      h('div', { class: 'hint', id: 'ndiallowednote', text: 'A source comes onto this list when an operator puts it on a pad while it is on the network (Play, Pads, Edit pads). ' + NDI_PAD_NOTE }), allowedBody);
    function drawAllowed(d) {
      allowedBody.textContent = '';
      var here = {};
      (d.sources || []).forEach(function (x) { here[x.id] = true; });
      (d.allowed || []).forEach(function (a) {
        var given = (d.addresses || []).indexOf(padNdiHost(a.from)) >= 0;
        allowedBody.appendChild(listRow({ cls: 'ndiallowed-entry', data: a.id, name: a.name, key: 'ndiallowed-' + a.id, redraw: function () { drawAllowed(d); },
          sub: a.from + ' \u00b7 ' + (given ? 'an address you gave' : 'found by its announcement') + ' \u00b7 ' + (here[a.id] ? 'on the network now' : 'not on the network now'),
          more: full ? [h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + a.name, onclick: function (e) {
            confirmRow('Remove ' + a.name + '? Pads that hold it stop playing it until a source is chosen for them again.', 'Remove', 'Keep it', function () {
              act('POST', '/api/ndi', { action: 'forget', id: a.id }, function (data) { moreOpen = null; drawAllowed(data); say(a.name + ' is removed.'); });
            }, e.currentTarget);
          } })] : null }));
      });
      if (!(d.allowed || []).length) allowedBody.appendChild(h('div', { class: 'empty', id: 'ndiallowedempty', text: 'No pad holds an NDI source yet.' }));
    }
    var first = true, drawn = '', scoped = '';
    function refresh() {
      clearTimeout(ndiTimer);
      api('GET', '/api/ndi').then(function (r) {
        if (!document.getElementById('ndicard')) return;
        ndiTimer = setTimeout(refresh, 2000);          // only the list of sources is ever drawn again, never the address form
        if (!r.ok) {
          if (first) { srcBody.textContent = ''; srcBody.appendChild(h('div', { class: 'hint', id: 'ndimsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); }
          return;
        }
        // Senders come and go, so the list is asked for every 2 seconds, but it is drawn again only when what it
        // shows changed: a button replaced between a finger going down and coming up loses the tap (D59).
        var now = JSON.stringify([r.data.setup, r.data.helper, r.data.ended, r.data.cut, r.data.notice, r.data.runtime, r.data.sources, r.data.playing, r.data.sound, r.data.sound_from]);
        if (now !== drawn && !ndiBusy) { drawn = now; drawSources(r.data); }
        soundLine.textContent = soundWords(r.data);
        if (first) drawAddresses(r.data);
        // the choices, the picker and the delay: drawn again only when what they show changed, and never under a
        // finger (a select that is open, a slider being moved)
        var held = document.activeElement, inUse = !!held && soundBody.contains(held) && (held.tagName === 'SELECT' || held.tagName === 'INPUT');
        if (first || (soundKeyOf(r.data) !== soundKey && !inUse)) drawSound(r.data);
        // the groups, the servers and the allowed sources: drawn again only when they changed, and never under an open form
        var scope = JSON.stringify([r.data.groups, r.data.groups_now, r.data.discovery, r.data.discovery_now, r.data.own_discovery, r.data.allowed, r.data.sources.map(function (x) { return x.id; }), r.data.helper, r.data.runtime.loaded]);
        if (first || (scope !== scoped && !addOpen.ndigroup && !addOpen.ndidisc && !moreOpen)) { scoped = scope; drawScope(r.data); drawAllowed(r.data); }      // always at first: a More left open on another page must not leave these cards empty (seen in CI's walk of the controls)
        else if (scopeNow.textContent !== scopeWords(r.data)) scopeNow.textContent = scopeWords(r.data);
        first = false;
        // the server this box runs, for the line under "Use this box's own discovery server": its own page's answer
        if (!full || !mod('ndi-discovery')) return;
        if (S.device && S.device.remote) { ownSrv = null; return drawOwnState(r.data); }
        api('GET', '/api/ndi/discovery').then(function (q) {
          if (!document.getElementById('ndicard')) return;
          ownSrv = q.ok ? q.data : null; drawOwnState(r.data);
        });
      });
    }
    refresh();
    return [srcCard, allowedCard, soundCard, scopeCard, addrCard];
  }
  // ---- updates (signed bundles, installed by nxlx-update as root; D33) ----
  var updateTimer = null;
  function updateCard() {
    var body = h('div', { class: 'list sp', id: 'updatebody' }, h('div', { class: 'hint', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'updatecard' }, h('h2', { text: 'Updates' }), body);
    var watchUntil = 0, startedAt = 0, roLocked = false;  // after Install, keep asking for a while: the panel itself restarts
    function later() {
      clearTimeout(updateTimer);
      if (body.isConnected && Date.now() < watchUntil) updateTimer = setTimeout(refresh, 3000);
    }
    function refresh() {
      if (!body.isConnected) return;
      api('GET', '/api/system/update').then(function (r) {
        if (!body.isConnected) return;
        if (held('update', refresh)) return;
        if (r.ok) draw(r.data); else later();
      }, later);
    }
    function start(source, version, where, control) {
      confirmRow('Install version ' + version + where + '? The panel and the player restart, so the picture stops for a moment. If the new version does not come up, the node goes back to this one by itself.',
        'Install', 'Not now', function () {
          act('POST', '/api/system/update', { source: source, version: version, confirm: 'update' }, function () {
            say('Update to ' + version + ' started.');
            startedAt = Date.now();
            watchUntil = startedAt + 10 * 60 * 1000;
            later();
          });
        }, control);
    }
    // Going back to the release before this one (J-057): the Owner's, asked in place, done as root by the updater. The refusals
    // are the node's own words (d.rollback.refusal), shown where the button would be.
    function day(t) { return t ? new Date(t * 1000).toLocaleDateString() : ''; }
    function goBack(rb) {
      var prev = rb.previous, cur = rb.current;
      var box = h('div', { class: 'list sp', id: 'updaterollback' }, h('div', { class: 'state', id: 'rollbackstate',
        text: prev ? 'The release before this one is version ' + prev.version + (prev.date ? ', installed around ' + day(prev.date) : '') + '.' : 'There is no earlier release on this node.' }));
      if (rb.refusal) box.appendChild(h('div', { class: 'hint warn', id: 'rollbackwhy', text: rb.refusal }));
      if (prev) box.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'rollbackgo', text: 'Go back to ' + prev.version, disabled: !!rb.refusal,
        onclick: function (e) {
          confirmRow('Go back to version ' + prev.version + (cur ? ' from ' + cur.version : '') + '? The node restarts its services and plays again in about a minute, so the picture stops for that time. ' +
            'Your settings, the paired devices and the PIN go back to the copy the node saved when it last left version ' + prev.version + ' (just before ' + (cur ? cur.version : 'the last update') + ' was installed' + (cur && cur.date ? ', around ' + day(cur.date) : '') + ', or, after you went back once, just before you did), if it kept a copy. A phone paired since then, maybe this one, has to pair again with the PIN. Anything you changed since is set aside in a file, not deleted. If this does not work the node returns to ' + (cur ? cur.version : 'where it was') + ' and says why here.',
            'Go back', 'Not now', function () {
              act('POST', '/api/system/update/rollback', { version: prev.version, confirm: 'rollback' }, function () {
                say('Going back to ' + prev.version + '. The node restarts; this page comes back by itself.');
                startedAt = Date.now();
                watchUntil = startedAt + 10 * 60 * 1000;
                later();
              });
            }, e.currentTarget, null, 30000);
        } })));
      return box;
    }
    // The kept settings disk (J-050, D148): what this start did with it, in words. Shown for the Owner only (this card is theirs).
    function keptLine(k, readOnly) {
      var names = { state: 'panel', player: 'player', netd: 'network helper', update: 'update copies', support: 'remote support', wifi: 'Wi-Fi' };
      var left = Object.keys(k.folders || {}).filter(function (n) { return k.folders[n] !== 'bound' && k.folders[n] !== 'not on this node'; });
      var text, warn = true;
      if (k.state === 'active') {
        text = 'Settings disk: in use. The PIN, scenes, devices, graphics, settings and Wi-Fi are kept across restarts' + (readOnly ? ', also with the read-only disk on.' : '.');
        warn = false;
      } else if (k.state === 'partial') {
        text = left.length ? 'Settings disk: in use, but not for ' + left.map(function (n) { return names[n] || n; }).join(', ') + ': ' + (readOnly ? 'what changes there is lost at the next restart.' : 'that part stays on the system disk.')
          : 'Settings disk: in use, but not every folder is on it. ' + (k.message || '');
      } else if (k.state === 'missing') {
        text = 'Settings disk: not found at this start. ' + (k.message || '');
      } else if (k.state === 'refused') {
        text = 'Settings disk: not used at this start. ' + (k.message || '');
      } else if (k.state === 'unknown') {
        text = 'Settings disk: ' + (k.message || 'it is set up, but this start did not say what it did with it.');
      } else {
        text = readOnly ? 'Settings disk: none is set up, so everything changed since this start is lost at the next restart.'
          : 'Settings disk: none is set up. It is only needed with the read-only disk on.';
        warn = readOnly;
      }
      return h('div', { class: warn ? 'hint warn' : 'hint', id: 'updatekept', 'data-state': k.state || 'off', text: text });
    }
    function row(name, state, problem, id, go) {
      return listRow({ cls: 'update-entry', name: name, state: state, problem: problem,
        primary: h('button', { class: 'btn on pri', id: id, text: 'Install', disabled: !!roLocked, onclick: function (e) { go(e.currentTarget); } }) });
    }
    function draw(d) {
      clearTimeout(updateTimer);
      if (asking(body)) { updateTimer = setTimeout(refresh, 3000); return; }       // a question is open: look again later
      body.textContent = '';
      var waiting = d.usb.length + d.inbox.length;
      body.appendChild(h('div', { class: 'state', id: 'updateversion', text: 'Version ' + d.version + ' is installed. ' + (waiting ? 'An update is waiting below.' : 'No update is waiting.') }));
      var last = d.last;
      if (last) {
        var words = last.action === 'rollback' ? { running: 'Going back: ', done: 'Last rollback: ', failed: 'Going back failed: ' }
          : { running: 'Updating: ', done: 'Last update: ', failed: 'Last update failed: ' };
        body.appendChild(h('div', { class: last.state === 'failed' ? 'hint warn' : 'hint', id: 'updatelast', text: (words[last.state] || '') + last.message + (last.at ? ' (' + new Date(last.at * 1000).toLocaleString() + ')' : '') }));
        if (last.state === 'running') watchUntil = Math.max(watchUntil, Date.now() + 60 * 1000);
        else if (startedAt && last.at && last.at * 1000 >= startedAt - 5000) watchUntil = 0;   // the update we started has ended
      }
      roLocked = !!d.read_only_root;
      if (roLocked) body.appendChild(h('div', { class: 'hint warn', id: 'updatereadonly', text: d.read_only_message || 'The system disk is read-only, so an update would be lost at the next restart.' }));
      if (d.kept) body.appendChild(keptLine(d.kept, roLocked));
      var seen = {};
      d.usb.forEach(function (b, i) {
        if (seen[b.version]) return;
        seen[b.version] = true;
        body.appendChild(row('Version ' + b.version, 'On the USB drive ' + b.drive, b.signed ? '' : 'Its .sig file is missing from the stick, so it will be refused. Copy both files to the stick.',
          'updateusb' + i, function (control) { start('usb', b.version, ' from the USB drive', control); }));
      });
      d.inbox.forEach(function (b, i) {
        body.appendChild(row('Version ' + b.version, 'Uploaded', b.signed ? '' : 'Its .sig file is missing. Upload that file too.',
          'updateinbox' + i, function (control) { start('inbox', b.version, '', control); }));
      });
      var pick = h('input', { type: 'file', id: 'updatepick', multiple: true, accept: '.gz,.sig,.sha256', hidden: true });
      pick.addEventListener('change', function () {
        var files = Array.prototype.slice.call(pick.files);
        files.sort(function (a, b) { return a.name.length - b.name.length; });   // the bundle first, then its .sig
        var next = function () {
          var f = files.shift();
          if (!f) { refresh(); return; }
          say('Uploading ' + f.name + '...');
          fetch('/api/system/update/upload?name=' + encodeURIComponent(f.name), { method: 'POST', credentials: 'same-origin',
            headers: { 'X-MCTL-Request': '1', 'Content-Type': 'application/octet-stream' }, body: f })
            .then(function (r) {
              return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || 'upload failed (HTTP ' + r.status + ')'); });
            })
            .then(function () { say(f.name + ' uploaded.'); next(); }, function (e) { say((e.message || 'The upload failed') + '. Choose the two update files and try again.', true); refresh(); });
        };
        next();
      });
      body.appendChild(pick);
      body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'updateupload', text: 'Upload an update', disabled: roLocked, onclick: function () { pick.click(); } })));
      if (d.rollback) body.appendChild(goBack(d.rollback));
      body.appendChild(h('details', { class: 'fold', id: 'updatehow' }, h('summary', { text: 'How to get an update' }), h('div', { class: 'list sp' },
        h('div', { class: 'hint', text: 'An update is two files with the same name: nxlx-N.N.N.tar.gz and nxlx-N.N.N.tar.gz.sig (N.N.N is the version). A .sha256 file may come with them and is optional.' }),
        h('div', { class: 'hint', text: 'From a USB stick: put both files in a folder named nxlx-update on the stick, plug it into the node, and the version shows here.' }),
        h('div', { class: 'hint', text: 'From this phone or laptop: tap Upload an update and choose both files.' }),
        h('div', { class: 'hint', text: 'Only updates signed with your key are installed. An older version is refused. A failed update goes back by itself.' }))));
      later();
    }
    setTimeout(refresh, 0);   // the card is put on the page after this returns; refresh() asks nothing until it is
    return card;
  }

  // ---- the secure connection: https:// with the owner's own root (D79, mctl/httpsbox.py, docs/HTTPS.md) ----
  var httpsForm = { names: null, trust: null };     // what was typed and what the trust check said, across redraws
  function httpsState(d) {
    if (!d.https) return st('setup', d.key ? 'HTTP only · request made' : 'HTTP only');
    var c = d.certificate || {};
    if (c.run_out) return st('problem', 'Certificate ran out ' + c.ends);
    if (c.soon) return st('check', 'Certificate ends ' + c.ends);
    return st('ready', 'On · until ' + c.ends);
  }
  // Which device is this, from its user agent, with the install steps in that platform's own words (docs/HTTPS.md,
  // "Facts"). Nothing here has met a real phone: the words come from the vendors' pages read on 2026-10-10.
  function httpsPlatform(ua) {
    ua = ua || '';
    // An iPad calls itself a Mac; the touch test tells them apart, and is asked only about this very device.
    var here = typeof navigator !== 'undefined' && ua === navigator.userAgent;
    var ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && here && typeof document !== 'undefined' && 'ontouchend' in document);
    if (/iPhone/.test(ua) || ipad) {
      return { name: ipad ? 'iPad' : 'iPhone', steps: ['Tap "Download the root certificate". Safari asks to allow the download, then says "Profile Downloaded".',
        'Open Settings. Tap "Profile Downloaded" near the top (or General, VPN & Device Management), then Install, and enter your passcode.',
        'Then go to Settings, General, About, Certificate Trust Settings, and turn on the switch under "Enable full trust for root certificates".',
        'Come back here and tap "Does this device trust the node?".'] };
    }
    if (/Android/.test(ua)) {
      return { name: 'Android', steps: ['Tap "Download the root certificate" and keep the file.',
        'Open Settings, Security (or Security & privacy), More security settings (or Advanced), Encryption & credentials, Install a certificate, CA certificate. The words differ by phone.',
        'Android warns that your data could be read; tap "Install anyway", enter your screen lock and choose the downloaded file.',
        'Chrome trusts it after that; most other apps do not, which is fine for the panel. Come back here and tap "Does this device trust the node?".'] };
    }
    if (/CrOS/.test(ua)) {
      return { name: 'Chromebook', steps: ['Click "Download the root certificate".',
        'In Chrome open Settings, Privacy and security, Security, Manage certificates, the Authorities tab, Import, and choose the file.',
        'Tick "Trust this certificate for identifying websites" and press OK.', 'Come back here and press "Does this device trust the node?".'] };
    }
    if (/Windows/.test(ua)) {
      return { name: 'Windows', steps: ['Click "Download the root certificate" and open the file.',
        'Press "Install Certificate...", choose Current User, then "Place all certificates in the following store", Browse, "Trusted Root Certification Authorities", and finish.',
        'Windows asks whether to install it and shows the thumbprint: press Yes. Edge and Chrome use it at once; Firefox has its own list (Settings, Privacy & Security, Certificates, View Certificates, Authorities, Import).',
        'Come back here and press "Does this device trust the node?".'] };
    }
    if (/Macintosh|Mac OS X/.test(ua)) {
      return { name: 'Mac', steps: ['Click "Download the root certificate" and double-click the file: Keychain Access opens and adds it to your login keychain.',
        'In Keychain Access find it (the name is "NXLX boxes root" unless you named it otherwise), double-click it, unfold Trust and set "When using this certificate" to Always Trust. Close the window and enter your password.',
        'Safari trusts it at once; restart Chrome. Firefox has its own list (Settings, Privacy & Security, Certificates, View Certificates, Authorities, Import).',
        'Come back here and press "Does this device trust the node?".'] };
    }
    if (/Linux|X11/.test(ua)) {
      return { name: 'Linux', steps: ['Click "Download the root certificate".',
        'Chrome and Chromium: Settings, Privacy and security, Security, Manage certificates, Authorities, Import, tick "Trust this certificate for identifying websites". Firefox: Settings, Privacy & Security, Certificates, View Certificates, Authorities, Import.',
        'Come back here and press "Does this device trust the node?".'] };
    }
    return { name: 'this device', steps: ['Click "Download the root certificate" and install it as a trusted root certificate authority the way this device does it.',
      'Come back here and press "Does this device trust the node?".'] };
  }
  // After a change the page is drawn from a fresh answer: the page machinery keeps a new answer for the state line
  // only, and a redraw alone would show the old one (seen in CI: no Download button after the request was made).
  function httpsReload() {
    return api('GET', '/api/https').then(function (r) { keepAnswer({ id: 'https' }, r); if (S.sys === 'https') redrawSystem(); return r; });
  }
  var httpsNoticeEl = null;
  function httpsNotice(data) {     // owner access is only over https:// now: say it once at the top, with the link
    if (!httpsNoticeEl) {
      httpsNoticeEl = h('div', { class: 'offline httpsnotice', id: 'httpsnotice', role: 'alert' });
      document.body.appendChild(httpsNoticeEl);
    }
    httpsNoticeEl.textContent = '';
    httpsNoticeEl.appendChild(h('span', { text: (data.error || 'Owner access is over the secure connection now.') + ' ' }));
    httpsNoticeEl.appendChild(h('a', { href: data.https, text: data.https }));
    httpsNoticeEl.hidden = false;
  }
  function httpsNames(d) {
    if (httpsForm.names !== null) return httpsForm.names;
    return (d.request_names && d.request_names.length ? d.request_names : d.default_names || []).join(', ');
  }
  function httpsStateCard(d) {
    var c = d.certificate, lines = [];
    if (!d.https) {
      lines.push(h('div', { class: 'kv', id: 'httpsline', text: 'HTTP only. ' + (d.load_error ? 'The certificate on the node could not be loaded: ' + d.load_error + '.' : 'No certificate is in use yet.') }));
    } else {
      lines.push(h('div', { class: 'kv', id: 'httpsline', text: 'HTTPS is on. Certificate for ' + c.names.join(', ') + ', from ' + c.starts + ', ends on ' + c.ends + '.' }));
      if (c.run_out) lines.push(h('div', { class: 'hint warn', id: 'httpswarn', text: 'The certificate ran out on ' + c.ends + '. Devices will refuse https:// until a new one is uploaded: download the request below, sign it again, upload the certificate.' }));
      else if (c.soon) lines.push(h('div', { class: 'hint warn', id: 'httpswarn', text: 'The certificate ends in ' + c.days_left + ' days. Download the request below, sign it again and upload the new certificate before then.' }));
      if (c.chained === false) lines.push(h('div', { class: 'hint warn', id: 'httpschain', text: 'The certificate in use was issued by the root before this one. Devices that installed the new root refuse https:// until a certificate from it is uploaded; devices with the old root keep working meanwhile.' }));
      if (!c.names_this_host && d.host) lines.push(h('div', { class: 'hint warn', text: 'It does not name ' + d.host + ', which is how you reached the node, so https://' + d.host + '/ would be refused. Use one of its names, or make a new request with this one in it.' }));
    }
    if (!d.clock_trusted) lines.push(h('div', { class: 'hint', text: 'The node\'s clock is not set from the network, so dates here are as the node counts them; your device judges the certificate by its own clock.' }));
    if (d.root_fingerprint) lines.push(h('div', { class: 'hint', id: 'httpsfp', text: 'Root this node trusts, SHA-256: ' + d.root_fingerprint + '. Compare it once with "python3 tools/boxcert.py root" on your computer.' }));
    lines.push(h('div', { class: 'hint', id: 'httpsyouare', text: d.secure ? 'You are reading this over https://. This device trusts the node.' : 'You are reading this over http://.' + (d.https ? ' Install the root below, then move to ' + d.https_address : '') }));
    var sw = toggle('httpsowneronly', 'Owner access only over the secure connection', d.owner_only, function (v) {
      act('POST', '/api/https/owner-only', { on: v }, function () { say(v ? 'From now on the PIN and owner devices work over https:// only.' : 'Owner access works over http:// again.'); httpsReload(); })
        .then(function (r) { if (!r.ok) { sw.sw.setAttribute('aria-checked', v ? 'false' : 'true'); } });
    }, d.secure ? (d.this_device_secure ? 'While on: the PIN is refused over http://, owner devices paired over http:// are told to pair again over https://, and guests notice nothing. The way back is the node itself (docs/HTTPS.md).'
      : 'This device was paired over http://. Log out, pair again here over https://, and then this switch works.')
      : 'This switch is changed over https:// only, so you cannot lock yourself out. Open ' + d.https_address + ' first.');
    if (!d.secure || !d.this_device_secure || (!d.https && !d.owner_only)) sw.sw.disabled = true;
    if (d.owner_only && !d.effective) lines.push(h('div', { class: 'hint warn', id: 'httpsrelief', text: d.relief === 'run_out'
      ? 'The certificate has run out, so devices refuse https://. The switch stays on: over http:// a device that is already paired as owner can download the request and upload a new certificate here, and nothing else; the PIN is still refused there. If no such device is left, open https:// and click through the browser\'s warning, or use the console (docs/HTTPS.md).'
      : 'The switch is on but has no effect while no certificate is in use: nobody is locked out.' }));
    return h('div', { class: 'card', id: 'httpsstate' }, h('h2', { text: 'State' }), h('div', { class: 'list sp' }, lines, sw));
  }
  function httpsCertificateCard(d) {
    var out = h('div', { class: 'msg inmsg', id: 'httpsresult', role: 'status' });
    var names = h('input', { type: 'text', class: 'text-input', id: 'httpsnames', value: httpsNames(d), autocomplete: 'off', spellcheck: 'false' });
    names.addEventListener('input', function () { httpsForm.names = names.value; });
    function request(newKey) {
      var list = names.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      act('POST', '/api/https/request', { names: list, new_key: !!newKey }, function (r) {
        httpsForm.names = null;
        sayAt(out, 'Request made for ' + r.names.join(', ') + '. Download it, sign it on your computer (python3 tools/boxcert.py sign ' + r.file + '), then upload the certificate here.');
        httpsReload();
      });
    }
    var pick = h('input', { type: 'file', id: 'httpspick', accept: '.pem,.crt,.cer,application/x-pem-file,application/x-x509-ca-cert', hidden: true });
    pick.addEventListener('change', function () {
      var f = pick.files && pick.files[0];
      pick.value = '';
      if (!f) return;
      if (f.size > 64 * 1024) return sayAt(out, f.name + ' is too large to be a certificate.', true);
      var read = f.text ? f.text() : new Promise(function (res) { var rd = new FileReader(); rd.onload = function () { res(rd.result); }; rd.readAsText(f); });
      read.then(function (text) {
        act('POST', '/api/https/certificate', { certificate: text }, function (r) {
          var c = r.status.certificate;
          sayAt(out, 'Certificate in use for ' + c.names.join(', ') + ', until ' + c.ends + '.' + (d.secure ? '' : ' Now install the root on this device (next card) and move to ' + r.status.https_address));
          httpsReload();
        }).then(function (r) { if (!r.ok) sayAt(out, r.data.error || 'The certificate was refused.', true); });
      });
    });
    var rows = [h('div', { class: 'hint', text: '1. Make the request on the node (its key never leaves it). 2. Download the request and sign it on your computer with tools/boxcert.py. 3. Upload the certificate file it wrote.' }),
      labelled('Names and addresses this node is reached by', names, 'Comma separated. The .local name first; add any other name you type for this node. No bare host name.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', id: 'httpsrequest', text: d.key ? 'Make the request again' : 'Make the request', onclick: function () { request(false); } }),
        d.request ? h('a', { class: 'btn grow', id: 'httpsdownload', href: '/api/https/request.csr', download: (d.host || 'box').split('.')[0] + '.csr', text: 'Download the request' }) : null),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', id: 'httpsupload', text: 'Upload the certificate...', onclick: function () { pick.click(); } }),
        d.previous ? h('button', { class: 'btn grow', id: 'httpsundo', text: 'Back to the one before', onclick: function () {
          act('POST', '/api/https/undo', {}, function (r) { sayAt(out, 'The earlier certificate is in use again, until ' + r.status.certificate.ends + '.'); httpsReload(); });
        } }) : null),
      pick, out];
    var rootPick = h('input', { type: 'file', id: 'httpsrootpick', accept: '.pem,.crt,.cer', hidden: true });
    rootPick.addEventListener('change', function () {
      var f = rootPick.files && rootPick.files[0];
      rootPick.value = '';
      if (!f) return;
      var read = f.text ? f.text() : new Promise(function (res) { var rd = new FileReader(); rd.onload = function () { res(rd.result); }; rd.readAsText(f); });
      read.then(function (text) {
        // ask the box what the new one is (a wrong confirm answers 409 with the fingerprint), then confirm in place
        api('POST', '/api/https/root', { root: text, confirm: '' }).then(function (r) {
          var m = /confirm: (.+)$/.exec(r.data.error || '');
          if (r.ok || !m) return sayAt(out, r.data.error || 'The root could not be read.', true);
          var fp = m[1], control = document.getElementById('httpsrootbtn');
          if (!control) return;
          confirmRow('Replace the root this node trusts? Old: ' + (d.root_fingerprint || 'none') + '. New: ' + fp + '. The next certificate must come from the new root; your devices need the new root installed.',
            'Replace the root', 'Keep it', function () {
              act('POST', '/api/https/root', { root: text, confirm: fp }, function () { sayAt(out, 'The root was replaced. Now sign this node\'s request with it and upload the certificate.'); httpsReload(); });
            }, control);
        });
      });
    });
    if (d.secure && d.this_device_secure && d.root) {
      rows.push(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'httpsrootbtn', text: 'Replace the root...', onclick: function () { rootPick.click(); } })), rootPick);
    }
    if (d.https || d.key) {
      rows.push(h('div', { class: 'row' },
        d.https ? h('button', { class: 'btn grow', id: 'httpsremove', text: 'Remove the certificate', onclick: function (e) {
          confirmRow('Remove the certificate? The node answers on http:// only until a new one is uploaded' + (d.owner_only ? ', and the owner-only switch has no effect meanwhile' : '') + '.', 'Remove it', 'Keep it', function () {
            act('POST', '/api/https/remove', {}, function () { say('HTTP only now.'); httpsReload(); });
          }, e.currentTarget);
        } }) : null,
        d.key ? h('button', { class: 'btn grow', id: 'httpsnewkey', text: 'New key', onclick: function (e) {
          confirmRow('Make a new key? The certificate in use stops fitting and is dropped: the node is http:// only until the new request is signed and uploaded.', 'New key', 'Keep the key', function () { request(true); }, e.currentTarget);
        } }) : null));
    }
    return h('div', { class: 'card', id: 'httpscert' }, h('h2', { text: 'Certificate' }), h('div', { class: 'list sp' }, rows));
  }
  function httpsDeviceCard(d) {
    var plat = httpsPlatform(navigator.userAgent);
    var out = h('div', { class: 'msg inmsg', id: 'httpstrust', role: 'status', text: httpsForm.trust || '' });
    function probe() {
      // The fetch below is a cross-origin one (http:// page, https:// box): the page's policy allows exactly that
      // origin, and only while the box has a certificate that carries this host (mctl/server.py page_csp). In every
      // other case the answer is known without asking, and asking would only trip the policy.
      if (d.secure) { httpsForm.trust = 'Yes: you are reading this over https://.'; return sayAt(out, httpsForm.trust); }
      if (!d.https) { httpsForm.trust = 'No. The node has no certificate in use yet.'; return sayAt(out, httpsForm.trust, true); }
      if (!(d.certificate && d.certificate.names_this_host)) {
        httpsForm.trust = 'No. The certificate does not carry ' + (d.host || 'this address') + ', so no device trusts the node by it. Open the node as ' + (d.certificate ? d.certificate.names.join(' or ') : 'one of its names') + ' and check again there.';
        return sayAt(out, httpsForm.trust, true);
      }
      sayAt(out, 'Asking ' + d.https_address + '...');
      fetch(d.https_address + 'api/https/probe', { mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
        .then(function () { httpsForm.trust = 'Yes. This device trusts the node. Open ' + d.https_address + ' and pair again there (it is a new address to the browser).'; sayAt(out, httpsForm.trust); },
          function () { httpsForm.trust = 'No. The root is not installed or not trusted yet on this device; follow the steps above.'; sayAt(out, httpsForm.trust, true); });
    }
    var rows = [h('div', { class: 'hint', text: 'Each of your own devices installs the root once and then trusts every node you sign. Guests do not do this; they stay on http://.' })];
    if (d.root) {
      rows.push(h('div', { class: 'hint', text: 'On ' + (plat.name === 'this device' ? 'this device' : 'an ' + plat.name).replace('an Mac', 'a Mac').replace('an Windows', 'Windows').replace('an Chromebook', 'a Chromebook').replace('an Linux', 'Linux') + ':'
        + (/iPhone|iPad/.test(plat.name) ? '' : ' (roughly: the exact words differ by version, and nobody has checked them on a real device yet)') }),
        h('ol', { class: 'hint', id: 'httpssteps' }, plat.steps.map(function (t) { return h('li', { text: t }); })),
        h('div', { class: 'row' }, h('a', { class: 'btn grow', id: 'httpsroot', href: '/api/https/root.crt', download: 'nxlx-root.crt', text: 'Download the root certificate' })));
    } else {
      rows.push(h('div', { class: 'hint', id: 'httpsnoroot', text: 'The node has no root certificate to give yet: it comes with the certificate file you upload (boxcert.py writes the node\'s certificate followed by the root).' }));
    }
    rows.push(h('div', { class: 'row' },
      h('button', { class: 'btn grow', id: 'httpsprobe', text: 'Does this device trust the node?', onclick: probe }),
      d.https && !d.secure ? h('a', { class: 'btn grow', id: 'httpsgo', href: d.https_address, text: 'Open ' + d.https_address }) : null), out);
    return h('div', { class: 'card', id: 'httpsdevices' }, h('h2', { text: d.secure ? 'This device' : 'Your devices' }), h('div', { class: 'list sp' }, rows));
  }
  window.mctlHttpsPlatform = httpsPlatform;       // for the browser test: the words per device, with injected user agents
  // D139: the certificate from the owner's signing service, asked for by the node itself
  function httpsAutoCard(d) {
    var a = d.auto || {}, out = h('div', { class: 'msg inmsg', id: 'httpsautoresult', role: 'status' });
    var url = h('input', { type: 'text', class: 'text-input', id: 'httpssigner', value: httpsForm.signer != null ? httpsForm.signer : (a.url || ''),
      placeholder: 'http://signing-computer.local:8781', autocomplete: 'off', spellcheck: 'false' });
    url.addEventListener('input', function () { httpsForm.signer = url.value; });
    var fp = h('input', { type: 'text', class: 'text-input', id: 'httpssignerfp', value: httpsForm.signerFp != null ? httpsForm.signerFp : (a.root_fingerprint || ''),
      placeholder: '64 hex digits', autocomplete: 'off', spellcheck: 'false' });
    fp.addEventListener('input', function () { httpsForm.signerFp = fp.value; });
    var state = a.state ? (a.words + (a.message ? ' ' + a.message : '')) : 'Not tried yet since the node started.';
    var rows = [h('div', { class: a.state === 'needs-fingerprint' ? 'kv warn' : 'kv', id: 'httpsauto', text: state }),
      h('div', { class: 'hint', text: 'The node asks your signing service for its certificate by itself: when it starts, after an update, and before the certificate runs out. Nothing to sign or upload by hand (docs/HTTPS.md, "Automatic certificates").' }),
      labelled('Signing service', url, 'Set at install. Change it only if the signing computer moved.'),
      labelled('Fingerprint of your root', fp, 'What python3 tools/boxcert.py root prints. A node that trusts no root yet takes only this one.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', id: 'httpssignersave', text: 'Save and try now', onclick: function () {
          act('POST', '/api/https/auto', { signer_url: url.value.trim(), root_fingerprint: fp.value.trim() }, function () { httpsForm.signer = null; httpsForm.signerFp = null; sayAt(out, 'Asking the signer now; this page updates in a few seconds.'); setTimeout(httpsReload, 4000); })
            .then(function (r) { if (!r.ok) sayAt(out, r.data.error || 'Not saved.', true); });
        } }),
        h('button', { class: 'btn grow', id: 'httpssignertry', text: 'Try now', onclick: function () {
          act('POST', '/api/https/auto', {}, function () { sayAt(out, 'Asking the signer now; this page updates in a few seconds.'); setTimeout(httpsReload, 4000); });
        } })), out];
    return h('div', { class: 'card', id: 'httpsautocard' }, h('h2', { text: 'Automatic certificate' }), h('div', { class: 'list sp' }, rows));
  }
  function httpsCards() {
    var d = (S.sysData.https || {}).now;
    if (!d) return [h('div', { class: 'card', id: 'httpsstate' }, h('div', { class: 'hint', text: 'Checking...' }))];
    var cards = [httpsStateCard(d), httpsAutoCard(d), httpsCertificateCard(d), httpsDeviceCard(d)];
    if (!d.openssl) cards.splice(1, 0, h('div', { class: 'card' }, h('div', { class: 'hint warn', id: 'httpsnoopenssl', text: 'This node has no openssl, so it cannot make a key. Install the openssl package on it (it comes with Debian), then come back.' })));
    return cards;
  }

  // ---- box care: settings export and import, diagnostics, factory reset (mctl/boxcare.py) ----
  var careForm = { passwords: false, media: '' };   // survives redraws
  function saveFile(name, data) {
    var url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
    var a = h('a', { href: url, download: name, hidden: true });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }
  function boxCareCards() {
    var pw = document.getElementById('exportpw'), md = document.getElementById('resetmedia');
    if (pw) careForm.passwords = pw.getAttribute('aria-checked') === 'true';       // read from the page before it is rebuilt
    if (md) careForm.media = md.value;
    var remote = !!(S.device && S.device.remote);
    var cards = [];

    // settings
    var tick = toggle('exportpw', 'Passwords in the file', careForm.passwords, function (v) { careForm.passwords = v; },
      'Projector passwords and stream logins. Keep a file that has them private.');
    var result = h('div', { class: 'msg inmsg', id: 'importresult', role: 'status' });
    var pick = h('input', { type: 'file', id: 'importpick', accept: '.json,application/json', hidden: true });
    function load(f) {
      say('Importing ' + f.name + '...');
      fetch('/api/system/settings/import?confirm=import', { method: 'POST', credentials: 'same-origin',
        headers: { 'X-MCTL-Request': '1', 'Content-Type': 'application/json' }, body: f })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, data: j }; }); },
          function () { return { ok: false, status: 0, data: { error: 'no connection to the node' } }; })
        .then(function (r) {
          if (!r.ok) return sayAt(document.getElementById('importresult'), (r.data.error || 'The import failed (HTTP ' + r.status + ')') + '. Nothing was changed. Choose a settings file this node or another one exported.', true);
          var lines = (r.data.problems || []).map(function (t) { return 'Check: ' + t; }).concat(r.data.notes || []);
          if (!r.data.passwords_in_file) lines.push('The file holds no passwords; ' + r.data.passwords_kept + ' already on this node were kept.');
          loadAll().then(function () {
            render();
            say('Settings imported.' + (r.data.problems && r.data.problems.length ? ' Some parts need a look (see the Settings file card).' : ''));
            var el = document.getElementById('importresult');
            if (el) el.textContent = lines.join(' · ');
          });
        });
    }
    pick.addEventListener('change', function () {
      var f = pick.files && pick.files[0];
      pick.value = '';
      var control = document.getElementById('importbtn');
      if (!f || !control) return;
      confirmRow('Replace this node\'s settings with ' + f.name + '? The PIN, the paired devices and remote support stay as they are. A copy of the present settings is kept on the node.',
        'Replace the settings', 'Keep mine', function () { load(f); }, control);
    });
    cards.push(h('div', { class: 'card', id: 'settingscard' }, h('h2', { text: 'Settings file' }),
      h('div', { class: 'list sp' },
        h('div', { class: 'hint', text: 'Save this node\'s settings as one file, or load them from one. The PIN, the paired devices and remote support are never in the file.' }),
        remote ? null : tick,
        h('div', { class: 'row' },
          h('button', { class: 'btn grow', id: 'exportbtn', text: 'Export settings', onclick: function () {
            act('POST', '/api/system/settings/export', { passwords: !remote && tick.isOn() }, function (d) {
              saveFile(d.name, d.file);
              sayAt(document.getElementById('importresult'), 'Settings saved as ' + d.name + (d.file.passwords_included ? ' (with passwords).' : ' (no passwords in it).'));
            });
          } }),
          remote ? null : h('button', { class: 'btn grow', id: 'importbtn', text: 'Import settings...', onclick: function () { pick.click(); } })),
        pick, result)));

    // diagnostics
    var note = h('div', { class: 'msg inmsg', id: 'diagnote', role: 'status' });
    cards.push(h('div', { class: 'card', id: 'diagcard' }, h('h2', { text: 'Diagnostics' }),
      h('div', { class: 'list sp' },
        h('div', { class: 'hint', text: 'One file to send to whoever is helping you: versions, the board, modules, health and the settings. No PIN, password, code or key is in it.' }),
        h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'diagbtn', text: 'Download diagnostics file', onclick: function () {
          act('GET', '/api/system/diagnostics', null, function (d) {
            saveFile(d.name, d.file);
            say('Diagnostics saved as ' + d.name + '.');
            note.textContent = d.file.log && d.file.log.note ? 'Log: ' + d.file.log.note : 'Saved as ' + d.name + '.';
          });
        } })),
        note)));

    // factory reset: never through remote support
    if (!remote) {
      var media = h('select', { class: 'text-input', id: 'resetmedia' },
        [['', 'Choose...'], ['keep', 'Keep the clips on the node'], ['delete', 'Delete the clips too']].map(function (o) {
          return h('option', { value: o[0], text: o[1], selected: o[0] === careForm.media });
        }));
      media.addEventListener('change', function () { careForm.media = media.value; });
      var resetErr = h('div', { class: 'msg inmsg', id: 'resetresult', role: 'alert' });
      cards.push(h('div', { class: 'card', id: 'resetcard' }, h('h2', { text: 'Factory reset' }),
        h('div', { class: 'list sp' },
          h('div', { class: 'hint', text: 'Every setting goes back to how a new node starts, and every phone, tablet and guest is unpaired. You pair again with the new PIN on the node\'s display. The node\'s own key and certificate for https:// go too: it answers on http:// only, as a new node.' }),
          labelled('What happens to the clips', media),
          h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'resetbtn', text: 'Reset to factory settings', onclick: function (e) {
            if (!media.value) return sayAt(resetErr, 'Choose what happens to the clips first.', true);
            var clips = media.value === 'delete' ? 'ALL CLIPS ON THE NODE ARE DELETED.' : 'The clips stay.';
            confirmRow('Reset this node to factory settings? All settings are lost and every device is unpaired, this one too. ' + clips + ' The https:// certificate and key go too. This cannot be undone.',
              'Reset this node', 'Keep everything', function () {
                act('POST', '/api/system/factory-reset', { confirm: 'factory-reset', media: media.value }, function () {
                  careForm = { passwords: false, media: '' };
                  S.device = null;
                  S.msg = '';
                  render();
                });
              }, e.currentTarget);
          } })),
          resetErr)));
    }
    return cards;
  }

  // ---- multi-box sync and video wall -----------------------------------
  var syncTimer = null;
  // What was chosen or typed in the card and is not saved yet (vals), and the saved value each field was drawn from
  // (drawn). The card is rebuilt by every answer and, while the box is a server or a client, every 2 seconds: a
  // rebuild between choosing a column and pressing Save put the saved column back, and Save then sent that.
  var syncForm = { vals: {}, drawn: {}, wallOpen: false, choosing: false };
  var SYNC_FIELDS = ['syncgroup', 'wallcols', 'wallrows', 'wallcol', 'wallrow', 'wallbezel'];
  // Read the page just before anything is rebuilt (as the Network card does): a field that differs from what it was
  // drawn from is kept.
  function keepSyncForm() {
    SYNC_FIELDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el || typeof el.value !== 'string') return;
      if (el.value !== syncForm.drawn[id]) syncForm.vals[id] = el.value; else delete syncForm.vals[id];
    });
  }
  function syncCard() {
    var body = h('div', { class: 'list sp', id: 'syncbody' }, h('div', { class: 'hint', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'synccard' }, h('h2', { text: 'Nodes in step' }), body);
    var full = can('full');
    // Saves are counted: an answer that is older than a later save does not clear that save's message and is not
    // drawn over it; the card asks again instead. `sent` is what the fields held at the click: once saved, a field
    // that still holds it is no longer a change, and one that was changed again meanwhile is kept.
    var posts = 0;
    function post(b, sent) {
      var n = ++posts;
      return act('POST', '/api/sync', b, function (data) {
        if (n !== posts) return refresh();
        say('Saved');
        Object.keys(sent || {}).forEach(function (id) { syncForm.drawn[id] = sent[id]; });
        draw(data);
      });
    }
    function refresh() {
      var n = posts;
      api('GET', '/api/sync').then(function (r) {
        if (!card.isConnected || !r.ok) return;
        if (n !== posts) return refresh();
        if (held('sync', refresh)) return;
        draw(r.data);
      });
    }
    function field(id, saved) {
      syncForm.drawn[id] = String(saved);
      return id in syncForm.vals ? syncForm.vals[id] : String(saved);
    }
    function draw(d) {
      clearTimeout(syncTimer);
      if (asking(body)) { syncTimer = setTimeout(refresh, 2000); return; }
      keepSyncForm();
      body.textContent = '';
      var c = d.config, f = d.follow || {};
      var line = c.role === 'off' ? 'Off: this node plays on its own.' :
        c.role === 'server' ? 'This node leads: it is the server of group "' + c.group + '". ' + (d.sent ? d.sent + ' messages sent.' : 'Nothing sent yet.') :
        'This node follows: it is a client of group "' + c.group + '", ' + (d.server ? 'following ' + d.server + '. ' : 'listening for the node that leads. ') +
          (f.state || '') + (f.file ? ', ' + f.file : '') + (typeof f.error_ms === 'number' ? ', ' + f.error_ms + ' ms off' : '');
      body.appendChild(h('div', { class: 'state', id: 'syncline', text: line }));
      if (c.role !== 'off') syncTimer = setTimeout(refresh, 2000);
      if (!full) return;
      function choose(role) { syncForm.choosing = false; post({ role: role }); }
      if (c.role === 'off' || syncForm.choosing) {
        // the first thing asked: what this box does. Two large choices.
        body.appendChild(h('div', { class: 'field', id: 'syncask', text: 'What does this node do?' }));
        body.appendChild(h('div', { class: 'list sp', id: 'syncroles' },
          h('button', { class: 'btn bigchoice' + (c.role === 'server' ? ' on' : ''), id: 'syncrole-server', 'aria-pressed': c.role === 'server' ? 'true' : 'false', onclick: function () { choose('server'); } },
            h('b', { text: 'Lead' }), h('span', { text: 'Other nodes follow this one.' })),
          h('button', { class: 'btn bigchoice' + (c.role === 'client' ? ' on' : ''), id: 'syncrole-client', 'aria-pressed': c.role === 'client' ? 'true' : 'false', onclick: function () { choose('client'); } },
            h('b', { text: 'Follow' }), h('span', { text: 'This node follows another.' })),
          c.role !== 'off' ? h('button', { class: 'btn', id: 'syncrole-off', text: 'Neither: play on its own', onclick: function (e) {
            confirmRow(c.role === 'server' ? 'Stop leading? The other nodes stop following this one.' : 'Stop following? This node plays on its own.', 'Play on its own', 'Keep it', function () { choose('off'); }, e.currentTarget);
          } }) : null));
        if (c.role === 'off') body.appendChild(h('div', { class: 'hint', text: 'One node leads and the others follow its clip, position, pause and blackout. Every node needs the same clips with the same file names.' }));
      } else {
        body.appendChild(h('div', { class: 'row wrap', id: 'syncroles' },
          h('button', { class: 'btn grow', id: 'syncchange', text: 'Change what this node does', onclick: function () { syncForm.choosing = true; draw(d); } }),
          h('button', { class: 'btn grow', id: 'syncrole-off', text: 'Play on its own', onclick: function (e) {
            confirmRow(c.role === 'server' ? 'Stop leading? The other nodes stop following this one.' : 'Stop following? This node plays on its own.', 'Play on its own', 'Keep it', function () { choose('off'); }, e.currentTarget);
          } })));
      }
      if (c.role === 'off') return;
      var group = h('input', { class: 'text-input mono', id: 'syncgroup', value: field('syncgroup', c.group), maxlength: 24 });
      var groupOut = h('div', { class: 'msg inmsg', id: 'syncgroupresult', role: 'status' });
      body.appendChild(h('div', { class: 'fieldwrap' }, h('label', { class: 'field', for: 'syncgroup', text: 'Group name' }),
        h('div', { class: 'row' }, group, h('button', { class: 'btn', id: 'syncgroupsave', text: 'Save', onclick: function () { post({ group: group.value.trim() }, { syncgroup: group.value }); } })),
        h('div', { class: 'hint', text: 'The same on every node that plays together.' }), groupOut));
      body.appendChild(h('div', { class: 'hint', text: 'Every node needs the same clips with the same file names (in its media folder or at the top of a USB drive).' }));
      // The video wall: folded unless it is in use
      var w = c.wall, nums = function (lo, hi) { var a = []; for (var i = lo; i <= hi; i++) a.push(i); return a; };
      var inUse = w.cols > 1 || w.rows > 1;
      function pick(id, values, saved, fmt) {
        var cur = field(id, saved);
        return h('select', { class: 'text-input', id: id }, values.map(function (v) { return h('option', { value: String(v), text: fmt(v), selected: String(v) === cur }); }));
      }
      var cols = pick('wallcols', nums(1, 8), w.cols, function (v) { return v + (v === 1 ? ' column' : ' columns'); });
      var rows = pick('wallrows', nums(1, 8), w.rows, function (v) { return v + (v === 1 ? ' row' : ' rows'); });
      // this screen's place: only the columns and rows the chosen size has
      var col = pick('wallcol', nums(0, +cols.value - 1), w.col, function (v) { return 'Column ' + (v + 1); });
      var row = pick('wallrow', nums(0, +rows.value - 1), w.row, function (v) { return 'Row ' + (v + 1); });
      function limit(sel, n, word) {
        var cur = Math.min(+sel.value || 0, n - 1);
        sel.textContent = '';
        nums(0, n - 1).forEach(function (v) { sel.appendChild(h('option', { value: String(v), text: word + ' ' + (v + 1), selected: v === cur })); });
      }
      cols.addEventListener('change', function () { limit(col, +cols.value, 'Column'); });
      rows.addEventListener('change', function () { limit(row, +rows.value, 'Row'); });
      var bezel = h('input', { class: 'text-input mono', id: 'wallbezel', type: 'number', min: 0, max: 20, step: 0.5, value: field('wallbezel', w.bezel) });
      var wall = h('details', { class: 'fold', id: 'wallfold', open: inUse || syncForm.wallOpen },
        h('summary', { text: inUse ? 'Video wall: this screen is column ' + (w.col + 1) + ', row ' + (w.row + 1) + ' of ' + w.cols + ' by ' + w.rows : 'Video wall (not in use)' }),
        h('div', { class: 'list sp' },
          h('div', { class: 'hint', text: 'Several screens show one big picture, each its own part. 1 column and 1 row means no wall: this screen shows the whole picture.' }),
          h('div', { class: 'row wrap' }, labelled('Columns of the wall', cols), labelled('Rows of the wall', rows)),
          h('div', { class: 'row wrap' }, labelled('This screen\'s column', col), labelled('This screen\'s row', row)),
          labelled('Frame between screens (percent)', bezel, 'How much of a screen\'s width its frame takes. That much picture is hidden, so lines stay straight across screens.'),
          h('div', { class: 'row' }, h('button', { class: 'btn on pri grow', id: 'wallsave', text: 'Save wall', onclick: function () {
            post({ wall: { cols: +cols.value, rows: +rows.value, col: +col.value, row: +row.value, bezel: +bezel.value } },
              { wallcols: cols.value, wallrows: rows.value, wallcol: col.value, wallrow: row.value, wallbezel: bezel.value });
          } }))));
      wall.addEventListener('toggle', function () { syncForm.wallOpen = wall.open; });
      body.appendChild(wall);
    }
    refresh();
    return card;
  }

  // ---- projectors (PJLink) ---------------------------------------------
  var projForm = { name: '', host: '', port: '4352', password: '', protocol: 'pjlink' };  // survives redraws
  var projFound = '';  // what the last Test of the add form found, in words
  // How the box talks to a projector (D99): PJLink, which most have, and Epson's own control, which adds freeze,
  // brightness, Eco and the colour mode on an Epson.
  var PJ_PROTOS = [['pjlink', 'PJLink'], ['both', 'PJLink and Epson control'], ['epson', 'Epson control only']];
  var PJ_PROTO_NAME = { pjlink: 'PJLink', both: 'PJLink and Epson control', epson: 'Epson control only' };
  function projEpson(p) { return p.protocol === 'epson' || p.protocol === 'both'; }
  // The maker and the model as one name: not the maker twice when the model already starts with it (a projector answers "EPSON" and "EPSON X27").
  function makerModel(maker, model) {
    maker = String(maker || '').trim(); model = String(model || '').trim();
    if (maker && model && model.toLowerCase().indexOf(maker.toLowerCase()) === 0) maker = '';
    return [maker, model].filter(Boolean).join(' ');
  }
  // What a Test found, in words (the box never sends the password back, only whether it was needed and right).
  function projFoundText(t) {
    var pj = t.pjlink || {}, ep = t.epson || {}, out = [];
    if (pj.ok) out.push('PJLink answers' + (pj.maker || pj.model ? ': ' + makerModel(pj.maker, pj.model) : '') + '.' + (pj.password === 'right' ? ' The password is right.' : ''));
    else if (pj.password === 'needed') out.push('PJLink answers, but the projector asks for a password. Type it and test again.');
    else if (pj.password === 'wrong') out.push('PJLink answers, but the password is wrong.');
    else out.push('PJLink does not answer (' + (pj.error || 'no answer') + ').');
    if (ep.ok) out.push('Epson control answers' + (ep.serial ? ' (serial ' + ep.serial + ')' : '') + '.');
    else out.push('Epson control does not answer (' + (ep.error || 'no answer') + ').');
    out.push(t.suggest ? 'Best choice: ' + PJ_PROTO_NAME[t.suggest] + '.' : 'Nothing answered. Check the address, that the projector has power, and that network control is on in its menu.');
    return out.join(' ');
  }
  function protoSelect(id, value) {
    return h('select', { class: 'text-input', id: id }, PJ_PROTOS.map(function (x) { return h('option', { value: x[0], text: x[1], selected: value === x[0] }); }));
  }
  // The projector whose inputs are being named, with what was typed: { id, texts: { code: text } }; null when none.
  var projNaming = null;
  // The projector being edited, in place of its row: { id, name, host, port, password, clear, error }; null when none.
  // It survives redraws (the list is read again every 5 seconds). The password is only ever what was typed here.
  var projEdit = null;
  var projTimer = null;
  // What kind of socket an input is, from the PJLink standard's five kinds (the first digit of its code). The
  // standard names the kinds, not the sockets, so this is a hint; it has not been checked against a real projector.
  var PJ_KIND_HINT = { '1': ' (computer, VGA)', '3': ' (HDMI or DVI)', '4': ' (USB)' };
  var PJ_POWER = { 'on': 'On', 'off': 'Off', 'warming up': 'Warming up', 'cooling down': 'Cooling down' };
  function projectorsCard(full) {
    clearTimeout(projTimer);
    var body = h('div', { class: 'list sp', id: 'projbody' });
    var card = h('div', { class: 'card wide', id: 'projcard' }, h('h2', { text: 'Projectors' }), body);
    var states = {};  // id -> the last answer shown under it
    var shown = null; // what is on the page, to leave it alone while nothing changed
    function plainInput(i) { return i.name + (PJ_KIND_HINT[i.code.charAt(0)] || ''); }
    function inputText(p, code) {
      var i = p.inputs.filter(function (x) { return x.code === code; })[0];
      return i ? (i.label ? i.label + ' (' + i.name + ')' : plainInput(i)) : code;
    }
    function statusText(p) {
      var st = p.status || {};
      if (st.ok === undefined) return st.waiting ? 'Waiting for an earlier check to end' : 'Checking...';
      if (!st.ok) return 'No answer';
      var t = PJ_POWER[st.power] || st.power;
      if (st.input) t += ' · input ' + inputText(p, st.input);
      if (st.mute && (st.mute.picture || st.mute.sound)) t += ' · ' + (st.mute.picture && st.mute.sound ? 'picture and sound' : st.mute.picture ? 'picture' : 'sound') + ' muted';
      if (st.picture && st.picture.freeze) t += ' · frozen';
      if (st.lamps && st.lamps.length) t += ' · lamp ' + st.lamps.map(function (l) { return l.hours; }).join(', ') + ' h';
      return t;
    }
    function warningText(p) {
      var w = (p.status || {}).warnings || {}, out = [];
      ['error', 'warning'].forEach(function (level) {
        var names = Object.keys(w).filter(function (k) { return w[k] === level; });
        if (names.length) out.push((level === 'error' ? 'Error: ' : 'Warning: ') + names.join(', '));
      });
      return out.join('. ');
    }
    function detailsText(p) {
      var d = p.details;
      if (!d) return '';
      var who = makerModel(d.maker, d.model);
      return who + (d.name && d.name !== who ? (who ? ' "' + d.name + '"' : d.name) : '');
    }
    function where(p) { return p.host + (p.port !== 4352 ? ':' + p.port : ''); }
    function keep() {  // what is being typed, copied from the page before it is rebuilt (an input event can be lost)
      [['projname', 'name'], ['projhost', 'host'], ['projport', 'port'], ['projpw', 'password'], ['projproto', 'protocol']].forEach(function (f) {
        var el = document.getElementById(f[0]);
        if (el && body.contains(el)) projForm[f[1]] = el.value;
      });
      if (projEdit) [['projeditname', 'name'], ['projedithost', 'host'], ['projeditport', 'port'], ['projeditpw', 'password'], ['projeditproto', 'protocol']].forEach(function (f) {
        var el = document.getElementById(f[0]);
        if (el && body.contains(el) && !el.disabled) projEdit[f[1]] = el.value;
      });
      if (projNaming) Array.prototype.forEach.call(body.querySelectorAll('.proj-nameinput'), function (el) { projNaming.texts[el.getAttribute('data-code')] = el.value; });
    }
    function load(force) {
      clearTimeout(projTimer);
      api('GET', '/api/projectors').then(function (r) {
        if (!document.body.contains(card)) return;
        clearTimeout(projTimer);
        projTimer = setTimeout(function () { if (document.body.contains(card)) load(); }, 5000);
        if (!r.ok) {
          if (shown === null) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'projmsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); }
          return;
        }
        var a = document.activeElement;
        var typing = a && body.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName);
        // a question that is open, or a field being typed in, is never drawn over by the 5 second look
        if (force) draw(r.data);
        else if (JSON.stringify(r.data) !== shown && !typing && !asking(body) && !held('projectors', function () { if (document.body.contains(card)) load(); })) draw(r.data);
      });
    }
    // The add form's fields, filled in, in place of the projector's row. Only what was changed is sent: a password
    // field left empty is not sent at all, so the stored password stays; "Remove the password" sends an empty one.
    function editForm(p) {
      var e = projEdit, ids = 'projedit';
      var name = h('input', { class: 'text-input', id: ids + 'name', maxlength: 40, value: e.name });
      var host = h('input', { class: 'text-input mono', id: ids + 'host', value: e.host, autocomplete: 'off' });
      var port = h('input', { class: 'text-input mono', id: ids + 'port', type: 'number', min: 1, max: 65535, value: e.port });
      var pw = h('input', { class: 'text-input mono', id: ids + 'pw', type: 'password', autocomplete: 'new-password', disabled: e.clear });
      pw.value = e.clear ? '' : e.password;      // the property, not an attribute: a typed password never becomes page HTML
      var proto = protoSelect(ids + 'proto', e.protocol);
      var err = h('div', { class: 'msg err', id: ids + 'err', role: 'alert', text: e.error || '' });
      var moved = h('div', { class: 'hint', id: ids + 'moved', text: 'A new address or port: the node asks the projector at the new one who it is. The names you gave its inputs are kept.' +
        (p.has_password ? ' The stored password is then used at the new address. If the password belongs to the old projector only, remove it or type the new one.' : '') });
      function read() { e.name = name.value; e.host = host.value; e.port = port.value; e.protocol = proto.value; if (!e.clear) e.password = pw.value; }
      function change() {           // what would be sent
        var out = { id: p.id }, n = parseInt(e.port, 10);
        if (e.name.trim() !== p.name) out.name = e.name;
        if (e.protocol !== p.protocol) out.protocol = e.protocol;
        if (e.host.trim() !== p.host) out.host = e.host.trim();
        if (String(n) !== String(p.port)) out.port = n;
        if (e.clear) out.password = ''; else if (e.password) out.password = e.password;
        return out;
      }
      var clear = !p.has_password ? null : h('button', { class: 'switch', id: ids + 'clear', role: 'switch', 'aria-checked': e.clear ? 'true' : 'false', 'aria-label': 'Remove the password',
        onclick: function () { read(); e.clear = !e.clear; if (e.clear) e.password = ''; e.error = ''; draw(JSON.parse(shown), true); } });
      var save = h('button', { class: 'btn on pri grow', id: ids + 'save', text: 'Save changes', onclick: function () {
        read();
        var out = change();
        if (out.port !== undefined && !(out.port >= 1 && out.port <= 65535)) { e.error = 'The port is a number from 1 to 65535 (4352 unless it was changed on the projector).'; err.textContent = e.error; return; }
        save.disabled = true;
        api('POST', '/api/projectors', { edit: out }).then(function (r) {
          if (!projEdit || projEdit.id !== p.id) return;
          if (!r.ok) { e.error = r.data.error || 'Could not save the changes.'; err.textContent = e.error; save.disabled = false; return; }
          projEdit = null; delete states[p.id];
          say('Changes saved.'); draw(r.data, true); load();
        });
      } });
      function fresh() {
        read();
        var out = change();
        save.disabled = Object.keys(out).length < 2;
        moved.hidden = out.host === undefined && out.port === undefined;
        if (e.error) { e.error = ''; err.textContent = ''; }
      }
      [name, host, port, pw, proto].forEach(function (el) { el.addEventListener('input', fresh); });
      proto.addEventListener('change', fresh);
      var first = change();
      save.disabled = Object.keys(first).length < 2;
      moved.hidden = first.host === undefined && first.port === undefined;
      return h('div', { class: 'item proj-edit', id: 'projedit', 'data-id': p.id },
        h('b', { text: 'Edit ' + p.name }),
        h('label', { class: 'field', for: ids + 'name', text: 'Name' }), name,
        h('label', { class: 'field', for: ids + 'host', text: 'Address' }), host,
        h('div', { class: 'hint', text: 'The projector\'s IP address or name on this network. Only a private address (such as 192.168.x.x) is taken.' }),
        h('label', { class: 'field', for: ids + 'port', text: 'Port' }), port,
        h('div', { class: 'hint', text: '4352 unless it was changed on the projector.' }),
        moved,
        h('label', { class: 'field', for: ids + 'pw', text: 'PJLink password' }), pw,
        h('div', { class: 'hint', id: ids + 'pwhint', text: e.clear ? 'The password will be removed when you save.' :
          p.has_password ? 'A password is set. Type a new one to change it, or leave empty to keep it.' : 'No password is set. Type one if the projector asks for it.' }),
        clear ? h('label', { class: 'rot between' }, h('span', { text: 'Remove the password' }), clear) : null,
        h('label', { class: 'field', for: ids + 'proto', text: 'Control' }), proto,
        h('div', { class: 'hint', text: 'Epson control adds freeze, brightness, Eco and the colour mode on an Epson. Test in More says which the projector answers.' }),
        h('div', { class: 'row' }, save,
          h('button', { class: 'btn grow', id: ids + 'cancel', text: 'Cancel', onclick: function () { projEdit = null; draw(JSON.parse(shown), true); } })),
        err);
    }
    function run(pid, action, label, extra) {
      var msg = { id: pid, action: action };
      Object.keys(extra || {}).forEach(function (k) { msg[k] = extra[k]; });
      api('POST', '/api/projector', msg).then(function (r) {
        if (!r.ok) { say((r.data.error || 'The projector did not answer') + '. Check that it has power and is on the network, then try again.', true); return load(true); }
        var failed = [], waiting = false;
        Object.keys(r.data.results).forEach(function (k) {
          var x = r.data.results[k];
          states[k] = x.ok ? (x.power ? 'Power: ' + x.power : (x.pending ? '' : label + ': done')) : 'It did not work: ' + x.error;
          if (!x.ok) failed.push(x.error);
          if (x.pending) waiting = true;
        });
        if (failed.length) say(plural(failed.length, 'projector') + ' did not answer: ' + failed[0] + '. Check its power and network cable, then try again.', true);
        else say(waiting ? 'The projector is not ready yet; trying again for up to 90 seconds.' : label + ': done');
        load(true);
      });
    }
    // The one power button of a projector, from what it last said.
    function powerButton(p) {
      var st = p.status || {}, id = 'projpower-' + p.id;
      function still(text) { return h('button', { class: 'btn proj-power', id: id, text: text, disabled: true }); }
      if (st.ok === undefined) return still('Checking...');
      if (!st.ok) return h('button', { class: 'btn proj-power proj-retry', id: id, text: 'Try again', 'aria-label': 'Try ' + p.name + ' again', onclick: function () { run(p.id, 'state', 'Check now'); } });
      if (st.power === 'warming up') return still('Warming up...');
      if (st.power === 'cooling down') return still('Cooling down...');
      if (st.power === 'on' && S.remote) return still('On (switched off in the room)');      // D99: never through remote support
      if (st.power === 'on') return h('button', { class: 'btn proj-power', id: id, text: 'Turn off', 'aria-label': 'Turn off ' + p.name, onclick: function (e) {
        confirmRow('Turn off ' + p.name + '? It needs about a minute to cool before it can come on again.', 'Turn off', 'Keep it on', function () { run(p.id, 'off', 'Turn off'); }, e.currentTarget);
      } });
      return h('button', { class: 'btn on proj-power', id: id, text: 'Turn on', 'aria-label': 'Turn on ' + p.name, onclick: function () { run(p.id, 'on', 'Turn on'); } });
    }
    // The big buttons of a projector that is on: Mute (picture and sound, a hardware black) and, with Epson control,
    // Freeze. Each says what it will do, and is drawn pressed while the projector says it is so.
    function bigButtons(p) {
      var st = p.status || {}, mute = st.mute || {}, pic = st.picture || {}, muted = !!(mute.picture || mute.sound), row = [];
      row.push(h('button', { class: 'btn grow proj-mute' + (muted ? ' on' : ''), id: 'projmute-' + p.id, 'aria-pressed': muted ? 'true' : 'false',
        text: muted ? 'Unmute' : 'Mute (black)', 'aria-label': (muted ? 'Unmute ' : 'Mute ') + p.name,
        onclick: function () { run(p.id, muted ? 'unmute' : 'mute', muted ? 'Unmute' : 'Mute'); } }));
      if (projEpson(p)) row.push(h('button', { class: 'btn grow proj-freeze' + (pic.freeze ? ' on' : ''), id: 'projfreeze-' + p.id, 'aria-pressed': pic.freeze ? 'true' : 'false',
        text: pic.freeze ? 'Unfreeze' : 'Freeze', 'aria-label': (pic.freeze ? 'Unfreeze ' : 'Freeze ') + p.name,
        onclick: function () { run(p.id, pic.freeze ? 'unfreeze' : 'freeze', pic.freeze ? 'Unfreeze' : 'Freeze'); } }));
      return h('div', { class: 'row proj-big' }, row);
    }
    // Brightness, Eco and the colour mode over Epson control. Not through remote support (they stay after it).
    function pictureBlock(p) {
      var st = p.status || {}, pic = st.picture;
      if (!pic) return st.picture_error ? h('div', { class: 'hint warn proj-picerr', text: 'Picture settings not read: ' + st.picture_error + '.' }) : null;
      if (S.remote) return h('div', { class: 'hint', text: 'Brightness, Eco and the colour mode are changed by someone in the room, not through remote support.' });
      var out = [];
      if (pic.brightness !== null && pic.brightness !== undefined) {
        var bval = h('span', { class: 'k', text: String(pic.brightness) });
        var bright = h('input', { id: 'projbright-' + p.id, type: 'range', min: 0, max: 255, step: 1, value: pic.brightness });
        bright.addEventListener('input', function () { bval.textContent = bright.value; });
        bright.addEventListener('change', function () { run(p.id, 'brightness', 'Brightness ' + bright.value, { value: +bright.value }); });
        out.push(h('div', { class: 'fieldwrap proj-bright' }, h('label', { class: 'field', for: bright.id }, 'Brightness ', bval), bright,
          h('div', { class: 'hint', text: 'Sent when you let go. The projector keeps its nearest step, so the number may change a little.' })));
      }
      if (pic.light) out.push(toggle('projeco-' + p.id, 'Eco light', pic.light === 'eco', function (v) {
        run(p.id, 'light', v ? 'Eco on' : 'Eco off', { value: v ? 'eco' : 'normal' });
      }, 'Dimmer and quieter, and the lamp lasts longer.'));
      var modes = pic.colour_modes || [];
      if (pic.colour_mode && modes.length) {
        var sel = h('select', { class: 'text-input proj-cmode', id: 'projcmode-' + p.id, onchange: function () {
          if (sel.value && sel.value !== pic.colour_mode) run(p.id, 'colour_mode', 'Colour mode ' + sel.value, { value: sel.value });
        } }, modes.map(function (m) {
          return h('option', { value: m.code, selected: m.code === pic.colour_mode,
            text: 'Mode ' + m.code + (m.code === pic.colour_mode ? ' (in use)' : m.known ? '' : ' (not tried yet)') });
        }));
        out.push(labelled('Colour mode', sel, 'Epson numbers its colour modes, and the names differ by model: try one and look at the wall. A mode the projector does not have is refused and not offered again.'));
      }
      return out.length ? h('div', { class: 'list sp proj-picture' }, out) : null;
    }
    // "Name the inputs": one row per input with a text field and Show, one Save names. Its own panel, so that
    // naming an input never switches the projector to it.
    function namingPanel(p) {
      var n = projNaming, fields = {};
      function changed() { return p.inputs.filter(function (i) { return (n.texts[i.code] === undefined ? i.label : n.texts[i.code]).trim() !== i.label; }); }
      var err = h('div', { class: 'msg inmsg', id: 'projnameserr', role: 'alert' });
      var save = h('button', { class: 'btn on pri grow', id: 'projnamessave', text: 'Save names', onclick: function () {
        keep();
        var todo = changed();
        save.disabled = true;
        (function next(last) {
          var i = todo.shift();
          if (!i) { projNaming = null; say('Names saved.'); if (last) draw(last, true); return load(true); }
          api('POST', '/api/projectors', { label: { id: p.id, input: i.code, label: n.texts[i.code].trim() } }).then(function (r) {
            if (!r.ok) { save.disabled = false; return sayAt(err, (r.data.error || 'Could not save the name') + '. Use up to 24 letters, digits and spaces.', true); }
            next(r.data);
          });
        })(null);
      } });
      save.disabled = !changed().length;
      return h('div', { class: 'addform proj-names', id: 'projnames', 'data-id': p.id },
        h('div', { class: 'field', text: 'Name the inputs of ' + p.name }),
        h('div', { class: 'hint', text: 'Naming an input does not switch the projector. Give each one the name of what is plugged into it.' }),
        p.inputs.map(function (i) {
          var f = fields[i.code] = h('input', { class: 'text-input proj-nameinput', id: 'projname-' + p.id + '-' + i.code, 'data-code': i.code, maxlength: 24, placeholder: 'Matrix',
            value: n.texts[i.code] === undefined ? i.label : n.texts[i.code] });
          f.addEventListener('input', function () { n.texts[i.code] = f.value; save.disabled = !changed().length; });
          return h('div', { class: 'fieldwrap proj-namerow' }, h('label', { class: 'field', for: f.id, text: plainInput(i) }),
            h('div', { class: 'row' }, f, can('live') ? h('button', { class: 'btn', text: 'Show', 'aria-label': 'Show ' + plainInput(i) + ' on ' + p.name,
              onclick: function () { keep(); run(p.id, 'input', 'Input ' + inputText(p, i.code), { input: i.code }); } }) : null));
        }),
        h('div', { class: 'row' }, save, h('button', { class: 'btn grow', id: 'projnamescancel', text: 'Close', onclick: function () { projNaming = null; draw(JSON.parse(shown), true); } })),
        err);
    }
    function draw(d, fresh) {
      if (!fresh) keep();
      shown = JSON.stringify(d);
      if (projEdit && !d.projectors.some(function (p) { return p.id === projEdit.id; })) projEdit = null;     // removed from another device
      if (projNaming && !d.projectors.some(function (p) { return p.id === projNaming.id; })) projNaming = null;
      function redraw() { draw(JSON.parse(shown)); }
      body.textContent = '';
      var n = d.projectors.length, live = can('live');
      var lit = d.projectors.filter(function (p) { return /^(on|warming)/.test((p.status || {}).power || ''); }).length;
      if (n) body.appendChild(h('div', { class: 'state', id: 'projline', text: plural(n, 'projector') + ', ' + (lit ? lit + ' on.' : 'none on.') + ' The node asks each one how it is every few seconds.' }));
      else body.appendChild(h('div', { class: 'empty', id: 'projline', text: 'No projectors yet. On the projector, open its network menu and switch PJLink on. Then add it here.' }));
      if (n > 1 && live) body.appendChild(h('div', { class: 'row', id: 'projall' },
        h('button', { class: 'btn grow', id: 'projallon', text: 'All on', onclick: function (e) {
          confirmRow('Turn on all ' + n + ' projectors?', 'Turn all on', 'Not now', function () { run('all', 'on', 'All on'); }, e.currentTarget);
        } }),
        S.remote ? null : h('button', { class: 'btn grow', id: 'projalloff', text: 'All off', onclick: function (e) {
          confirmRow('Turn off all ' + n + ' projectors? They need about a minute to cool before they can come on again.', 'Turn all off', 'Keep them on', function () { run('all', 'off', 'All off'); }, e.currentTarget);
        } })));
      var list = h('div', { class: 'list sp splitlist', id: 'projlist' });
      d.projectors.forEach(function (p) {
        var st = p.status || {}, mute = st.mute || {}, warn = warningText(p), silent = st.ok === false;
        if (full && projEdit && projEdit.id === p.id) return list.appendChild(editForm(p));
        var below = [];
        if (live && !silent && st.power === 'on') {
          below.push(bigButtons(p));
          if (projEpson(p)) below.push(pictureBlock(p));
        }
        if (live && !silent && p.protocol === 'epson') {
          below.push(h('div', { class: 'hint proj-noinputs', text: 'Inputs are chosen over PJLink. To choose them here, edit the projector and set Control to PJLink and Epson control.' }));
        } else if (live && !silent) {
          if (p.inputs.length) {
            var sel = h('select', { class: 'text-input proj-input', id: 'projinput-' + p.id, onchange: function () {
              if (sel.value) run(p.id, 'input', 'Input ' + inputText(p, sel.value), { input: sel.value });
            } }, [h('option', { value: '', text: 'Choose...', selected: !st.input && !st.pending_input })].concat(p.inputs.map(function (i) {
              return h('option', { value: i.code, text: inputText(p, i.code), selected: i.code === (st.pending_input || st.input) });
            })));
            below.push(labelled('Input', sel));
          } else {
            below.push(h('div', { class: 'hint proj-noinputs', text: 'Inputs appear once the projector is on. Turn it on, wait for On, then tap Read inputs.' }));
            below.push(h('div', { class: 'row' }, h('button', { class: 'btn grow proj-readinputs', text: 'Read inputs', 'aria-label': 'Read the inputs of ' + p.name, onclick: function () { run(p.id, 'identify', 'Read inputs'); } })));
          }
        }
        if (full && projNaming && projNaming.id === p.id && p.inputs.length) below.push(namingPanel(p));
        function act1(action, label) { return h('button', { class: 'btn', text: label, 'aria-label': label + ' on ' + p.name, onclick: function () { run(p.id, action, label); } }); }
        var more = !live ? [] : [
          silent ? null : mute.picture ? act1('unmute_picture', 'Show the picture') : act1('mute_picture', 'Blank the picture'),
          silent ? null : mute.sound ? act1('unmute_sound', 'Unmute the sound') : act1('mute_sound', 'Mute the sound'),
          full && p.inputs.length ? h('button', { class: 'btn proj-namebtn', text: 'Name the inputs', 'aria-label': 'Name the inputs of ' + p.name, onclick: function () {
            keep(); projNaming = { id: p.id, texts: {} }; moreOpen = null; draw(JSON.parse(shown), true);
          } }) : null,
          h('button', { class: 'btn', text: 'Check now', 'aria-label': 'Check ' + p.name, onclick: function () { run(p.id, 'state', 'Check now'); } }),
          h('button', { class: 'btn', text: 'Read details again', 'aria-label': 'Read the details of ' + p.name + ' again', onclick: function () { run(p.id, 'identify', 'Read details again'); } }),
          full ? h('button', { class: 'btn proj-testbtn', text: 'Test', 'aria-label': 'Test which control ' + p.name + ' answers', onclick: function () {
            states[p.id] = 'Testing PJLink and Epson control...'; redraw();
            api('POST', '/api/projectors', { test: { id: p.id } }).then(function (r) {
              states[p.id] = r.ok ? projFoundText(r.data.test) : (r.data.error || 'Could not test it') + '.';
              say(states[p.id], !r.ok); load(true);
            });
          } }) : null,
          full ? h('button', { class: 'btn proj-editbtn', text: 'Edit', 'aria-label': 'Edit ' + p.name, onclick: function () {
            keep();
            projEdit = { id: p.id, name: p.name, host: p.host, port: String(p.port), password: '', protocol: p.protocol || 'pjlink', clear: false, error: '' };
            moreOpen = null;
            draw(JSON.parse(shown), true);
            var first = document.getElementById('projeditname');
            if (first) first.focus();
          } }) : null,
          full ? h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + p.name, onclick: function (e) {
            confirmRow('Remove ' + p.name + '? The node forgets its address, its password and the names of its inputs. The projector itself stays as it is.', 'Remove', 'Keep it', function () {
              act('POST', '/api/projectors', { remove: p.id }, function (data) { moreOpen = null; say(p.name + ' is removed.'); draw(data, true); });
            }, e.currentTarget);
          } }) : null];
        var who = detailsText(p);
        var entry = listRow({ cls: 'proj-entry', data: p.id, name: p.name, key: 'proj-' + p.id, redraw: redraw,
          sub: (who ? who + ' · ' : '') + where(p) + (p.has_password ? ' · password set' : '') + (p.protocol && p.protocol !== 'pjlink' ? ' · ' + PJ_PROTO_NAME[p.protocol] : ''), subCls: 'proj-details',
          state: h('div', { class: 'state proj-status' }, statusText(p), warn ? h('span', { class: 'proj-warn', text: ' · ' + warn }) : null),
          problem: silent ? 'Not answering at ' + where(p) + '. Is it plugged in at the wall, and is PJLink switched on in its network menu?' + (st.error ? ' (The node says: ' + st.error + '.)' : '') : '',
          note: [st.pending_input ? 'Switching to ' + inputText(p, st.pending_input) + ' when the projector is ready (up to 90 seconds).' : (st.notice ? st.notice.text : ''), states[p.id]].filter(Boolean).join(' '),
          primary: live ? powerButton(p) : null, more: more, below: below.length ? h('div', { class: 'list sp proj-below' }, below) : null });
        entry.setAttribute('data-power', st.ok === undefined ? 'checking' : st.ok ? String(st.power) : 'no answer');      // for a style that draws the state as a chip
        list.appendChild(entry);
      });
      var side = !full ? null : addBlock('proj', 'a projector', !n, function (cancel) {
        var name = h('input', { class: 'text-input', id: 'projname', placeholder: 'Main wall', maxlength: 40, value: projForm.name });
        var host = h('input', { class: 'text-input mono', id: 'projhost', placeholder: '192.168.1.50', value: projForm.host, autocomplete: 'off' });
        var port = h('input', { class: 'text-input mono', id: 'projport', type: 'number', min: 1, max: 65535, value: projForm.port });
        var pw = h('input', { class: 'text-input mono', id: 'projpw', type: 'password', autocomplete: 'new-password' });
        pw.value = projForm.password;     // the property, not an attribute: a typed password never becomes page HTML
        var err = h('div', { class: 'msg inmsg', id: 'projerr', role: 'alert' });
        name.addEventListener('input', function () { projForm.name = name.value; });
        host.addEventListener('input', function () { projForm.host = host.value; });
        port.addEventListener('input', function () { projForm.port = port.value; });
        pw.addEventListener('input', function () { projForm.password = pw.value; });
        var proto = protoSelect('projproto', projForm.protocol);
        proto.addEventListener('change', function () { projForm.protocol = proto.value; });
        var found = h('div', { class: 'msg inmsg', id: 'projfound', role: 'status', text: projFound });
        var test = h('button', { class: 'btn grow', id: 'projtest', text: 'Test', onclick: function () {
          keep();
          test.disabled = true;
          found.textContent = projFound = 'Asking the projector over PJLink and Epson control...';
          api('POST', '/api/projectors', { test: { host: projForm.host, port: parseInt(projForm.port || '4352', 10), password: projForm.password } }).then(function (r) {
            test.disabled = false;
            projFound = r.ok ? projFoundText(r.data.test) : (r.data.error || 'Could not test that address') + '.';
            found.textContent = projFound;
            if (r.ok && r.data.test.suggest) { projForm.protocol = r.data.test.suggest; proto.value = r.data.test.suggest; }
          });
        } });
        return h('div', { class: 'addform', id: 'projform' }, h('div', { class: 'field', text: 'Add a projector' }),
          labelled('Name', name, 'What people in the room call it.'),
          labelled('Address', host, 'The projector\'s IP address, from its network menu. Only a private address (such as 192.168.x.x) is taken.'),
          labelled('Port', port, '4352 unless it was changed on the projector.'),
          labelled('PJLink password', pw, 'Only if the projector asks for one. It is kept on the node and never shown again.'),
          labelled('Control', proto, 'PJLink works with most projectors. Epson control adds freeze, brightness, Eco and the colour mode on an Epson. Test finds out which the projector answers, and picks the best.'),
          h('div', { class: 'row' }, test), found,
          h('div', { class: 'row' },
            h('button', { class: 'btn on pri grow', id: 'projadd', text: 'Add', onclick: function () {
              keep();
              api('POST', '/api/projectors', { add: { name: projForm.name || projForm.host, host: projForm.host, port: parseInt(projForm.port || '4352', 10), password: projForm.password, protocol: projForm.protocol } }).then(function (r) {
                if (!r.ok) return sayAt(err, r.data.error || 'Could not add the projector. Check the address.', true);
                projForm = { name: '', host: '', port: '4352', password: '', protocol: 'pjlink' }; projFound = ''; addOpen.proj = false; say('Projector added. The node is asking it who it is.'); draw(r.data, true); load();
              });
            } }),
            cancel ? h('button', { class: 'btn grow', id: 'projcancel', text: 'Cancel', onclick: function () { keep(); cancel(); } }) : null),
          err);
      }, function () { keep(); draw(JSON.parse(shown), true); });
      body.appendChild(h('div', { class: 'split' + (n ? '' : ' alone') }, n ? list : null, side ? h('div', { class: 'splitside' }, side) : null));
    }
    load();
    return card;
  }
  // ---- schedule -------------------------------------------------------
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function blankSched() { return { id: '', time: '18:00', days: [0, 1, 2, 3, 4, 5, 6], action: 'play', file: '', loop: true, preset: '', label: '', scene: '', set: '' }; }
  var schedForm = blankSched();  // the entry being added, or (with an id) changed; survives redraws
  // "Every day", "Mon to Fri", "Sat, Sun", or a list
  function daysText(days) {
    var d = (days || []).slice().sort();
    if (d.length === 7) return 'Every day';
    if (d.length >= 3 && d[d.length - 1] - d[0] === d.length - 1) return DAYS[d[0]] + ' to ' + DAYS[d[d.length - 1]];
    return d.map(function (x) { return DAYS[x]; }).join(', ');
  }
  function boxTimeText(d) {
    var m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+)/.exec(d.now || '');
    if (!m) return d.now || '?';
    return DAYS[(new Date(+m[1], +m[2] - 1, +m[3]).getDay() + 6) % 7] + ' ' + (+m[3]) + ' ' + MONTHS[+m[2] - 1] + ', ' + m[4] + ':' + m[5] + ' (' + d.timezone + ')';
  }
  function scheduleCard() {
    var body = h('div', { class: 'list sp', id: 'schedbody' });
    var card = h('div', { class: 'card wide', id: 'schedcard' }, h('h2', { text: 'Schedule' }), body);
    var last = null, clock = null, sets = null;      // the last answer; the box clock's own state; the Vibes sets, when there are several
    function redraw() { if (last) draw(last); }
    // What each choice needs: a feature that may be switched off. The choice is then marked, and choosing it offers
    // the switch in place.
    var NEEDS = { vibes: ['shaders', 'vibes', 'Vibes'], scene: ['room', 'room', 'Room'], projector_on: ['projector', 'projectors', 'Projectors'], projector_off: ['projector', 'projectors', 'Projectors'] };
    function isOff(action) { return !!NEEDS[action] && !moduleOn(NEEDS[action][0]); }
    function save(entries, done, err) {
      api('POST', '/api/schedule', { enabled: last.enabled, entries: entries }).then(function (r) {
        if (!r.ok) return sayAt(err || null, (r.data.error || 'Could not save the schedule') + '. Nothing was changed.', true);
        if (done) done();
        draw(r.data);
      });
    }
    function form(d, cancel) {
      var f = schedForm, editing = !!f.id;
      var err = h('div', { class: 'msg inmsg', id: 'schederr', role: 'alert' });
      var time = h('input', { class: 'text-input mono', id: 'schedtime', type: 'time', value: f.time });
      time.addEventListener('input', function () { f.time = time.value; });
      function setDays(list) { f.days = list.slice(); draw(d); }
      function same(list) { return f.days.slice().sort().join() === list.join(); }
      var shortcuts = h('div', { class: 'row wrap', id: 'schedshort' }, [['Every day', [0, 1, 2, 3, 4, 5, 6]], ['Weekdays', [0, 1, 2, 3, 4]], ['Weekend', [5, 6]]].map(function (sc) {
        return h('button', { class: 'btn small grow' + (same(sc[1]) ? ' on' : ''), text: sc[0], 'aria-pressed': same(sc[1]) ? 'true' : 'false', onclick: function () { setDays(sc[1]); } });
      }));
      var days = h('div', { class: 'row daychips', id: 'scheddays' }, DAYS.map(function (name, i) {
        var on = f.days.indexOf(i) >= 0;
        return h('button', { class: 'btn' + (on ? ' on' : ''), text: name, 'aria-pressed': on ? 'true' : 'false', onclick: function () {
          var at = f.days.indexOf(i);
          if (at >= 0) f.days.splice(at, 1); else f.days.push(i);
          draw(d);
        } });
      }));
      function opt(a) { return h('option', { value: a[0], text: a[1] + (isOff(a[0]) ? ' (' + NEEDS[a[0]][2] + ' is off)' : ''), selected: a[0] === f.action }); }
      var action = h('select', { class: 'text-input', id: 'schedaction' },
        [['play', 'Play a clip'], ['vibes', 'Start Vibes'], ['scene', 'Apply a Room scene'], ['projector_on', 'Projectors on'], ['projector_off', 'Projectors off'],
          ['blackout', 'Screen to black'], ['show', 'Screen back on'], ['stop', 'Stop playing']].filter(function (a) { return a[0] !== 'scene' || !!window.mctlRoom; }).map(opt),
        h('optgroup', { label: 'Advanced' }, opt(['preset', 'Old start script'])));
      var scene = window.mctlRoom ? window.mctlRoom.scheduleField(roomCtx(), action, f, function () { draw(d); }) : null;
      if (!f.file && S.media.length) f.file = S.media[0];
      var file = h('select', { class: 'text-input', id: 'schedfile' },
        S.media.length ? S.media.map(function (n) { return h('option', { value: n, text: n, selected: n === f.file }); }) : [h('option', { value: '', text: 'No clips on the node yet' })]);
      var preset = h('input', { class: 'text-input mono', id: 'schedpreset', placeholder: 'startlessonce05', value: f.preset, autocomplete: 'off' });
      var set = h('select', { class: 'text-input', id: 'schedset' }, [h('option', { value: '', text: 'The set that is in use then', selected: !f.set })].concat((sets || []).map(function (e) {
        return h('option', { value: e.id, text: e.name, selected: e.id === f.set });
      })));
      var label = h('input', { class: 'text-input', id: 'schedlabel', placeholder: 'Opening time', maxlength: 40, value: f.label });
      var wrap = { file: labelled('Clip', file), set: labelled('Which shaders', set), scene: scene ? labelled('Scene', scene) : null,
        preset: labelled('Start script name', preset, 'The name of an old start script, such as startlessonce05.') };
      var off = h('div', { id: 'schedoffwrap' });
      function fit() {
        var a = action.value;
        wrap.file.hidden = a !== 'play';
        wrap.preset.hidden = a !== 'preset';
        wrap.set.hidden = a !== 'vibes' || !sets || sets.length < 2 || isOff('vibes');
        if (wrap.scene) { wrap.scene.hidden = a !== 'scene' || isOff('scene'); scene.hidden = false; }
        off.textContent = '';
        if (isOff(a)) off.appendChild(offNotice('schedoff', NEEDS[a][1], NEEDS[a][2], function () { loadSets(); draw(d); }));
      }
      preset.addEventListener('input', function () { f.preset = preset.value; });
      action.addEventListener('change', function () { f.action = action.value; fit(); });
      file.addEventListener('change', function () { f.file = file.value; });
      set.addEventListener('change', function () { f.set = set.value; });
      label.addEventListener('input', function () { f.label = label.value; });
      fit();
      function done() { schedForm = blankSched(); addOpen.sched = false; moreOpen = null; }
      return h('div', { class: 'addform', id: 'schedform' }, h('div', { class: 'field', id: 'schedformtitle', text: editing ? 'Change the entry' : 'Add an entry' }),
        labelled('Time', time, 'By the node\'s own clock, shown above.'),
        h('div', { class: 'fieldwrap' }, h('div', { class: 'field', text: 'Days' }), shortcuts, days),
        labelled('What happens', action), off, wrap.file, wrap.set, wrap.scene, wrap.preset,
        labelled('Note (optional)', label, 'A word for yourself, shown in the list.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn on pri grow', id: 'schedadd', text: editing ? 'Save changes' : 'Add', onclick: function () {
            if (!f.days.length) return sayAt(err, 'Choose at least one day.', true);
            if (!/^\d\d:\d\d/.test(f.time)) return sayAt(err, 'Choose a time.', true);
            var entry = { time: f.time.slice(0, 5), days: f.days.slice(), action: f.action, label: f.label };
            if (editing) entry.id = f.id;
            if (f.action === 'play') { if (!f.file) return sayAt(err, 'There are no clips on the node yet. Upload one in the Library (under Play), or choose something else to happen.', true); entry.file = f.file; entry.loop = f.loop !== false; }
            if (f.action === 'preset') { if (!f.preset) return sayAt(err, 'Type the start script name.', true); entry.preset = f.preset.trim(); }
            if (f.action === 'scene') { if (!f.scene) return sayAt(err, isOff('scene') ? 'Switch Room on first, with the button above.' : 'There is no scene yet. Make one on the Room screen, or choose something else to happen.', true); entry.scene = f.scene; }
            if (f.action === 'vibes' && f.set) entry.set = f.set;
            save(editing ? d.entries.map(function (x) { return x.id === f.id ? entry : x; }) : d.entries.concat(entry), function () { done(); say(editing ? 'Entry changed.' : 'Entry added.'); }, err);
          } }),
          cancel || editing ? h('button', { class: 'btn grow', id: 'schedcancel', text: 'Cancel', onclick: function () { done(); draw(d); } }) : null),
        err,
        h('div', { class: 'hint', text: 'An entry runs only if the node is on at that minute. A missed entry is not caught up.' }));
    }
    function draw(d) {
      last = d;
      body.textContent = '';
      body.appendChild(h('div', { class: 'state', id: 'schedclock', text: 'Node time now: ' + boxTimeText(d) }));
      zoneBlock(d);
      var next = schedNextEntry(d);
      if (next) body.appendChild(h('div', { class: 'state', id: 'schednext', text: 'Next: ' + (next.off === 0 ? 'today' : next.off === 1 ? 'tomorrow' : next.off === 7 ? 'next ' + next.day : next.day) + ' ' + next.e.time + ', ' + schedWhat(next.e) }));
      if (clock && clock.clock_from_network === false) body.appendChild(h('div', { class: 'hint warn', id: 'schedclockwarn' },
        h('div', { text: 'The node clock was not set from the network, so it may be wrong. Compare the time above with your own before you trust the schedule.' }),
        clock.can_set ? h('div', { class: 'row' }, h('button', { class: 'btn', id: 'schedsetclock', text: 'Set the node clock to this phone\'s time', onclick: function () {
          act('POST', '/api/system/clock', { epoch: Math.round(Date.now() / 1000) }, function () { say('Node clock set.'); loadClock(); refresh(); });
        } })) : null));
      var list = h('div', { class: 'list sp splitlist', id: 'schedlist' });
      if (!d.entries.length) list.appendChild(h('div', { class: 'empty', id: 'schedempty', text: 'No entries yet. An entry makes something happen by itself at a set time on the days you choose: Vibes at opening time, the projectors off at night. Add the first one here.' }));
      d.entries.slice().sort(function (x, y) { return x.time < y.time ? -1 : x.time > y.time ? 1 : Math.min.apply(null, x.days) - Math.min.apply(null, y.days); }).forEach(function (e) {
        var ran = d.last[e.id], what = schedWhat(e) + (e.action === 'vibes' && e.set && sets ? ' (' + ((sets.filter(function (x) { return x.id === e.set; })[0] || {}).name || 'a set that was removed') + ')' : '');
        var needs = isOff(e.action) ? NEEDS[e.action][2] + ' is switched off, so this entry will do nothing.' : '';
        list.appendChild(listRow({ cls: 'sched-entry' + (schedForm.id === e.id ? ' editing' : ''), data: e.id, name: e.time + ' \u00b7 ' + what, key: 'sched-' + e.id, redraw: redraw,
          state: daysText(e.days) + (e.label ? ' \u00b7 ' + e.label : ''),
          problem: ran && !ran.ok ? 'The last run failed (' + ran.at + '): ' + ran.message : needs,
          note: ran && ran.ok ? 'Last ran ' + ran.at : '',
          more: [h('button', { class: 'btn', text: 'Edit', 'aria-label': 'Edit ' + e.time + ' ' + what, onclick: function () {
            schedForm = { id: e.id, time: e.time, days: e.days.slice(), action: e.action, file: e.file || '', loop: e.loop !== false, preset: e.preset || '', label: e.label || '', scene: e.scene || '', set: e.set || '' };
            addOpen.sched = true; moreOpen = null; draw(d);
            var first = document.getElementById('schedtime');
            if (first) first.focus();
          } }),
          h('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + e.time + ' ' + what, onclick: function (ev) {
            confirmRow('Remove ' + e.time + ' ' + what + ' (' + daysText(e.days) + ')? It will no longer happen.', 'Remove', 'Keep it', function () {
              save(d.entries.filter(function (x) { return x.id !== e.id; }), function () { moreOpen = null; if (schedForm.id === e.id) schedForm = blankSched(); say('Entry removed.'); });
            }, ev.currentTarget);
          } })] }));
      });
      var side = addBlock('sched', 'an entry', !d.entries.length || !!schedForm.id, function (cancel) { return form(d, cancel); }, redraw);
      body.appendChild(h('div', { class: 'split' }, list, h('div', { class: 'splitside' }, side)));
    }
    // The node's zone, how far it is from this device, a warning when they differ, and for the Owner the way to change it (J-129)
    function zoneBlock(d) {
      var zone = d.zone || d.timezone, mine = browserZone();
      body.appendChild(h('div', { class: 'state', id: 'schedzone', text: 'Node time zone: ' + zone + (d.zone && d.timezone ? ' (' + d.timezone + ')' : '') }));
      var diff = typeof d.utc_offset_minutes === 'number' ? d.utc_offset_minutes + new Date().getTimezoneOffset() : 0;     // node's offset minus this device's
      var differs = (d.zone && mine && !sameZone(d.zone, mine)) || diff !== 0;
      if (differs) body.appendChild(h('div', { class: 'hint warn', id: 'schedzonewarn',
        text: 'This node is on ' + zone + ' and this device is on ' + (mine || 'another zone') + (diff ? ': the node\'s time is ' + minutesText(diff) + (diff < 0 ? ' behind' : ' ahead of') + ' this device' : '')
          + '. Entries run at the node\'s time.' }));
      if (!tzAsk()) return;
      var sel = h('select', { class: 'text-input', id: 'schedzonesel', 'aria-label': 'Time zone of this node' });
      var all = (tzInfo.zones && tzInfo.zones.length ? tzInfo.zones : (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [])).slice();
      var seen = {};
      [mine].concat(all).forEach(function (z) {
        if (!z || seen[z]) return;
        seen[z] = true;
        sel.appendChild(h('option', { value: z, text: z === mine ? z + ' (this device)' : z }));
      });
      if (!seen[tzInfo.zone]) sel.appendChild(h('option', { value: tzInfo.zone, text: tzInfo.zone }));
      sel.value = mine && !sameZone(mine, tzInfo.zone) ? mine : tzInfo.zone;
      body.appendChild(h('div', { class: 'row' },
        h('label', { class: 'k', for: 'schedzonesel', text: 'Change the zone' }), sel,
        h('button', { class: 'btn', id: 'schedzoneset', text: 'Set zone', onclick: function () {
          if (sel.value === tzInfo.zone) return say('The node is on ' + tzInfo.zone + ' already.');
          tzSet(sel.value, function () { refresh(); });
        } })));
    }
    function loadClock() {
      api('GET', '/api/system').then(function (r) {
        if (!r.ok || !body.isConnected) return;
        clock = { clock_from_network: (r.data.clock || {}).clock_from_network, can_set: !!r.data.system_actions };
        if (clock.clock_from_network === false && !asking(body)) redraw();
      });
    }
    function loadSets() {
      if (!moduleOn('shaders')) return;
      api('GET', '/api/shaders').then(function (r) {
        if (!r.ok || !body.isConnected || !r.data.sets) return;
        var had = JSON.stringify(sets);
        sets = r.data.sets.map(function (e) { return { id: e.id, name: e.name }; });
        var a = document.activeElement;
        if (JSON.stringify(sets) !== had && !asking(body) && !(a && body.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName))) redraw();
      });
    }
    function refresh() {
      api('GET', '/api/schedule').then(function (r) {
        if (!document.getElementById('schedcard')) return;
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'schedmsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
        draw(r.data);
      });
    }
    refresh(); loadClock(); loadSets();
    loadTz().then(function () { if (last && body.isConnected && tzAsk() && !asking(body)) draw(last); });
    return card;
  }
  // ---- network (wired) ------------------------------------------------
  var netTimer = null;
  var netForm = { mode: 'dhcp', iface: null, vals: {}, adv: false };  // survives redraws of the System screen, so typing is never wiped
  var NET_FIELDS = ['netaddr', 'netprefix', 'netgw', 'netdns', 'netssid', 'netpass'];
  // Copy what is on screen into netForm just before anything is rebuilt. Relying on each field's input event
  // alone lost a value on a slow runner; reading the page at the moment of the redraw cannot miss one.
  function keepNetForm() {
    NET_FIELDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el && typeof el.value === 'string') { if (el.value) netForm.vals[id] = el.value; else delete netForm.vals[id]; }
    });
  }
  function clearNetForm() {
    netForm.vals = {};
    NET_FIELDS.forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
  }
  var NET_MODES = [
    ['dhcp', 'Automatic (DHCP)', 'Take an address from a router.'],
    ['static', 'Fixed address', 'You choose the address. Use a range your other gear is on.'],
    ['linklocal', 'Direct cable', 'Laptop plugged straight into the node; no router. The node uses a 169.254.x.x address.'],
    ['share', 'Serve addresses', 'The node hands out addresses to whatever is plugged in.']
  ];
  var WIFI_MODES = [
    ['dhcp', 'Join a network', 'Join a Wi-Fi network and take an address from its router.'],
    ['static', 'Join, fixed address', 'Join a Wi-Fi network with an address you choose.'],
    ['hotspot', 'Own hotspot', 'The node makes its own Wi-Fi network (WPA2) and hands out addresses to phones and tablets that join it.'],
    ['off', 'Wi-Fi off', 'Switch Wi-Fi off. Saved networks are kept.']
  ];
  var WIFI_SECURITY = [['wpa-psk', 'WPA2 or WPA2/WPA3 password'], ['sae', 'WPA3 only'], ['open', 'Open (no password)']];
  function wifiLine(i, w) {
    if (!w) return 'wi-fi';
    if (w.hardware === false) return 'wi-fi · blocked (a switch, or no Wi-Fi country set)';
    if (w.radio === false) return 'wi-fi · off';
    var now = w.ports && w.ports[i.name];
    if (!now) return 'wi-fi · not connected';
    return 'wi-fi · ' + (now.hotspot ? 'own hotspot “' : 'joined “') + now.ssid + '”';
  }
  function networkCard() {
    var body = h('div', { class: 'list sp', id: 'netbody' });
    var card = h('div', { class: 'card wide', id: 'netcard' }, h('h2', { text: 'Network' }), body);
    var mode = netForm.mode;
    var out = { iface: null, address: null, prefix: null, gateway: null, dns: null, ssid: null, pass: null, security: null,
      hidden: null, band: null, secs: null, preview: null, msg: null };
    function refresh() { if (card.isConnected) look(); }      // as in Health
    function look() {
      clearTimeout(netTimer);
      api('GET', '/api/network').then(function (r) {
        if (!card.isConnected) return;
        if (held('network', refresh)) return;
        if (!r.ok) { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'netmsg', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); return; }
        draw(r.data);
      });
    }
    function value(el) { return el ? el.value.trim() : ''; }
    function config(kind) {
      var c = { iface: value(out.iface), mode: mode, revert_seconds: parseInt(value(out.secs) || '60', 10) };
      if (mode === 'static' || mode === 'share' || mode === 'hotspot') {
        if (value(out.address)) c.address = value(out.address);
        if (value(out.prefix)) c.prefix = parseInt(value(out.prefix), 10);
      }
      if (mode === 'static') {
        if (value(out.gateway)) c.gateway = value(out.gateway);
        c.dns = value(out.dns).split(/[ ,]+/).filter(Boolean);
      }
      if (kind === 'wifi' && mode !== 'off') {
        c.ssid = out.ssid ? out.ssid.value : '';          // a network name may start or end with a space
        c.security = mode === 'hotspot' ? 'wpa-psk' : out.security.value;
        if (c.security !== 'open') c.password = out.pass ? out.pass.value : '';
        if (mode === 'hotspot') c.band = out.band.value; else c.hidden = !!(out.hidden && out.hidden.isOn());
      }
      return c;
    }
    function draw(d) {
      if (asking(body)) { netTimer = setTimeout(refresh, 2000); return; }
      keepNetForm();
      body.textContent = '';
      var ports = h('div', { class: 'list sp', id: 'netports' }, h('div', { class: 'field', text: 'Now' }));
      d.interfaces.forEach(function (i) {
        ports.appendChild(h('div', { class: 'item' },
          h('span', {}, i.kind === 'wired' ? 'Cable (' + i.name + ')' : 'Wi-Fi (' + i.name + ')', h('br'), h('span', { class: 'state', id: 'netline-' + i.name, text: i.kind === 'wired'
            ? 'wired \u00b7 ' + (i.carrier ? 'connected' : 'nothing plugged in') + (i.speed_mbps ? ' \u00b7 ' + i.speed_mbps + ' Mbit/s' : '')
            : wifiLine(i, d.wifi) })),
          h('span', { class: 'mono', text: (i.addresses || []).join(', ') || 'no address' })));
      });
      var form = h('div', { class: 'list sp', id: 'netform' });
      var cols = h('div', { class: 'split even' }, ports, form);
      body.appendChild(cols);
      body = form;                 // the rest of this function fills the form column
      try { fill(d); } finally { body = cols.parentNode; }
    }
    function fill(d) {
      if (!d.helper) body.appendChild(h('div', { class: 'hint warn', id: 'netmsg', text: 'The part of the node that changes the network is not running, so a change cannot be tried. Restart the node; if this stays, tell whoever looks after it.' }));
      if (d.reverting) { body.appendChild(h('div', { class: 'msg err', id: 'netreverting', role: 'alert', text: 'Restoring the previous network. If this page stops responding, reconnect to the node at its old address.' })); netTimer = setTimeout(refresh, 2000); }
      if (d.pending) return drawPending(d.pending);
      if (!d.interfaces.length) return body.appendChild(h('div', { class: 'hint', text: 'No network port found on this node.' }));
      var names = d.interfaces.map(function (i) { return i.name; });
      if (names.indexOf(netForm.iface) < 0) netForm.iface = names[0];
      function kindOf(name) { return d.interfaces.filter(function (i) { return i.name === name; })[0].kind; }
      out.iface = h('select', { class: 'text-input', id: 'netiface' }, d.interfaces.map(function (i) {
        return h('option', { value: i.name, text: (i.kind === 'wifi' ? 'Wi-Fi (' : 'Cable (') + i.name + ')', selected: i.name === netForm.iface });
      }));
      var modes = h('div', { class: 'row wrap', id: 'netmodes' });
      var help = h('div', { class: 'hint', id: 'nethelp' });
      var fields = h('div', { class: 'list sp', id: 'netfields' });
      function kind() { return kindOf(out.iface.value); }
      function modeList() { return kind() === 'wifi' ? WIFI_MODES : NET_MODES; }
      function remember(el) {
        if (netForm.vals[el.id]) el.value = netForm.vals[el.id];
        el.addEventListener('input', function () { netForm.vals[el.id] = el.value; });
      }
      function input(id, label, placeholder, extra, hint) {
        var el = h('input', Object.assign({ class: 'text-input mono', id: id, placeholder: placeholder }, extra || {}));
        remember(el);
        fields.appendChild(labelled(label, el, hint));
        return el;
      }
      function scanList(list) {
        list.textContent = '';
        list.appendChild(h('div', { class: 'hint', text: 'Looking for networks...' }));
        api('POST', '/api/network/scan', { iface: out.iface.value }).then(function (r) {
          list.textContent = '';
          if (!r.ok) return list.appendChild(h('div', { class: 'msg inmsg err', text: (r.data.error || 'Could not look for networks') + '. Try again in a moment.' }));
          if (!r.data.networks.length) return list.appendChild(h('div', { class: 'hint', text: 'No networks found. Move the node closer to the Wi-Fi, or type the name below.' }));
          r.data.networks.forEach(function (n) {
            var usable = n.security !== 'unsupported';
            list.appendChild(h('button', { class: 'btn' + (n.in_use ? ' on' : ''), disabled: !usable,
              text: n.ssid + ' · ' + n.signal + '%' + (n.security === 'open' ? ' · open' : '') + (usable ? '' : ' · not supported'),
              onclick: function () {
                out.ssid.value = netForm.vals.netssid = n.ssid;
                out.security.value = n.security;
                drawPass();
                if (out.pass) out.pass.focus();
              } }));
          });
        });
      }
      function drawPass() {
        var wrap = document.getElementById('netpasswrap');
        if (!wrap) return;
        wrap.textContent = '';
        out.pass = null;
        if (mode !== 'hotspot' && out.security && out.security.value === 'open') return;
        out.pass = h('input', { class: 'text-input mono', id: 'netpass', type: 'password', autocomplete: 'off' });
        remember(out.pass);
        wrap.appendChild(labelled(mode === 'hotspot' ? 'Password for the hotspot' : 'Wi-Fi password', out.pass, mode === 'hotspot' ? '8 to 63 characters. People type it to join the node\'s Wi-Fi.' : ''));
      }
      function drawFields() {
        fields.textContent = '';
        out.address = out.prefix = out.gateway = out.dns = out.ssid = out.pass = out.security = out.hidden = out.band = null;
        modeList().forEach(function (m) { if (m[0] === mode) help.textContent = m[2]; });
        if (kind() === 'wifi' && mode !== 'off') {
          if (mode !== 'hotspot') {
            var list = h('div', { class: 'row wrap', id: 'netscan' });
            fields.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'netscanbtn', text: 'Find networks', onclick: function () { scanList(list); } })));
            fields.appendChild(list);
          }
          out.ssid = input('netssid', mode === 'hotspot' ? 'Name of the node\'s Wi-Fi' : 'Network name', mode === 'hotspot' ? 'NXLX node' : 'Studio Wi-Fi', { autocomplete: 'off' });
          if (mode !== 'hotspot') {
            out.security = h('select', { class: 'text-input', id: 'netsec', onchange: drawPass },
              WIFI_SECURITY.map(function (x) { return h('option', { value: x[0], text: x[1] }); }));
            fields.appendChild(labelled('Security', out.security));
          }
          fields.appendChild(h('div', { id: 'netpasswrap' }));
          if (mode === 'hotspot') {
            out.band = h('select', { class: 'text-input', id: 'netband' },
              h('option', { value: 'bg', text: '2.4 GHz (reaches further, every device)' }), h('option', { value: 'a', text: '5 GHz (faster, less crowded)' }));
            fields.appendChild(labelled('Band', out.band));
          } else {
            out.hidden = toggle('nethidden', 'Hidden network', false, null, 'Switch on for a network that does not show in the list.');
            fields.appendChild(out.hidden);
          }
        }
        if (mode === 'static' || mode === 'share' || mode === 'hotspot') {
          out.address = input('netaddr', 'Address', mode === 'hotspot' ? '10.43.0.1' : mode === 'share' ? '10.42.0.1' : '192.168.1.50', { inputmode: 'decimal' },
            mode === 'static' ? 'The node\'s own address. Choose one in the range your other gear uses that nothing else has.' : 'The node\'s own address. Leave empty for the usual one.');
          out.prefix = input('netprefix', 'Size of the network', '24', { inputmode: 'numeric' }, '24 is the usual size (the same as 255.255.255.0). Leave empty for 24.');
        }
        if (mode === 'static') {
          out.gateway = input('netgw', 'Router (optional)', '192.168.1.1', { inputmode: 'decimal' }, 'The address of the router, for reaching the internet. Leave empty on a network with no router.');
          out.dns = input('netdns', 'Name servers (optional)', '192.168.1.1, 9.9.9.9', null, 'Usually the router\'s address. Leave empty if the node needs no internet names.');
        }
        drawPass();
      }
      function drawModes() {
        modes.textContent = '';
        modeList().forEach(function (m) {
          modes.appendChild(h('button', { class: 'btn' + (m[0] === mode ? ' on' : ''), text: m[1], 'aria-pressed': m[0] === mode ? 'true' : 'false',
            onclick: function () { mode = netForm.mode = m[0]; drawModes(); drawFields(); } }));
        });
      }
      function drawSecs() {
        var wifi = kind() === 'wifi';
        out.secs.textContent = '';
        [30, 60, 120, 300].forEach(function (n) {
          out.secs.appendChild(h('option', { value: n, text: n < 120 ? n + ' seconds' : (n / 60) + ' minutes', selected: n === (wifi ? 120 : 60) }));
        });
      }
      function fitMode() {
        var ok = modeList().some(function (m) { return m[0] === mode; });
        if (!ok) mode = netForm.mode = 'dhcp';
      }
      out.secs = h('select', { class: 'text-input', id: 'netsecs' });
      out.iface.addEventListener('change', function () { netForm.iface = out.iface.value; fitMode(); drawModes(); drawFields(); drawSecs(); });
      out.preview = h('pre', { class: 'mono', id: 'netplan', hidden: true });
      out.msg = h('div', { class: 'msg', id: 'netresult', role: 'status' });
      fitMode();
      var ifaceWrap = labelled('Which connection to change', out.iface);
      ifaceWrap.hidden = d.interfaces.length < 2;         // one port: nothing to choose
      body.appendChild(ifaceWrap);
      body.appendChild(h('div', { class: 'field', text: 'How it gets its address' }));
      body.appendChild(modes); body.appendChild(help); body.appendChild(fields);
      drawModes(); drawFields(); drawSecs();
      var wifiOffAsked = false;
      var applyBtn = h('button', { class: 'btn on pri grow', id: 'netapply', text: 'Try this setting', onclick: function () {
          var c = config(kind());
          if (c.mode === 'off' && !wifiOffAsked) {
            return confirmRow('Switch Wi-Fi off? A phone that reaches the node over Wi-Fi loses it. The change goes back by itself unless it is confirmed from a wired connection.',
              'Switch Wi-Fi off', 'Keep Wi-Fi on', function () { wifiOffAsked = true; applyBtn.click(); }, applyBtn);
          }
          wifiOffAsked = false;
          out.msg.className = 'msg'; out.msg.textContent = 'Trying it...';
          api('POST', '/api/network/apply', c).then(function (r) {
            if (!r.ok) { out.msg.className = 'msg err'; out.msg.textContent = (r.data.error || 'Could not try it') + '. Nothing was changed.'; return; }
            var where;
            if (c.mode === 'hotspot') where = ' Join the Wi-Fi “' + c.ssid + '” with this phone or tablet, then open http://' + (c.address || '10.43.0.1') + ' and press Confirm before the timer runs out.';
            else if (c.mode === 'static' || c.mode === 'share') where = ' If this page stops responding, open http://' + (c.address || '10.42.0.1') + ' and press Confirm before the timer runs out.';
            else if (c.ssid) where = ' If this page stops responding, join “' + c.ssid + '” yourself, find the node there (for example at http://' + location.hostname + ') and press Confirm before the timer runs out.';
            else where = ' If this page stops responding, find the node at its new address and press Confirm before the timer runs out.';
            S.netNote = 'Applied.' + where;
            clearNetForm();
            refresh();
          });
        } });
      body.appendChild(h('div', { class: 'row' }, applyBtn));
      body.appendChild(out.msg);
      body.appendChild(h('div', { class: 'hint', text: 'A change can cut this connection. The node tries it and goes back by itself unless you confirm it, and also if it restarts before you do.' }));
      var adv = h('details', { class: 'fold', id: 'netadv', open: netForm.adv }, h('summary', { text: 'Advanced' }), h('div', { class: 'list sp' },
        labelled('Go back by itself after', out.secs, 'How long you have to confirm before the node goes back to the network it had.'),
        h('div', { class: 'row' },
        h('button', { class: 'btn grow', id: 'netpreview', text: 'Show the commands', onclick: function () {
          api('POST', '/api/network/plan', config(kind())).then(function (r) {
            out.preview.hidden = !r.ok; out.msg.className = 'msg' + (r.ok ? '' : ' err');
            out.msg.textContent = r.ok ? '' : (r.data.error || 'Invalid');
            if (r.ok) out.preview.textContent = r.data.commands.join('\n');
          });
        } })),
        h('div', { class: 'hint', text: 'The commands the node would run for this setting. Nothing is changed by looking.' }),
        out.preview));
      adv.addEventListener('toggle', function () { netForm.adv = adv.open; });
      body.appendChild(adv);
    }
    function drawPending(p) {
      var what = p.mode === 'hotspot' ? 'own hotspot “' + p.ssid + '”' : p.ssid ? 'joining “' + p.ssid + '”' + (p.mode === 'static' ? ' (fixed address)' : '')
        : p.mode === 'off' ? 'Wi-Fi off' : p.mode;
      body.appendChild(h('div', { class: 'card', id: 'netpending', role: 'alert' },
        h('div', { class: 'field', text: 'Waiting for your confirmation: ' + p.iface + ' to ' + what }),
        h('div', { class: 'state', id: 'netleft', text: 'Reverts in ' + p.seconds_left + ' s' }),
        h('div', { class: 'hint', text: S.netNote || '' }),
        h('div', { class: 'row' },
          h('button', { class: 'btn on pri grow', id: 'netconfirm', text: 'Confirm: keep this network', onclick: function () {
            api('POST', '/api/network/confirm', {}).then(function (r) { S.netNote = r.ok ? '' : (r.data.error || ''); refresh(); });
          } }),
          h('button', { class: 'btn grow', id: 'netrevert', text: 'Go back now', onclick: function () {
            api('POST', '/api/network/revert', {}).then(function () { S.netNote = ''; refresh(); });
          } }))));
      netTimer = setTimeout(refresh, 1000);
    }
    look();
    return card;
  }
  var oscForm = { port: null, allow: null }, oscAdv = false, oscTimer = null;
  function oscCard() {
    clearTimeout(oscTimer);
    clearTimeout(oscKeyTimer);
    var body = h('div', { class: 'list sp', id: 'oscbody' }, h('div', { class: 'state', id: 'oscline', text: 'Loading...' }));
    var card = h('div', { class: 'card', id: 'osccard' }, h('h2', { text: 'OSC' }), body);
    function count(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    function lineText(d) {
      if (d.error) return 'Problem: ' + d.error + '. Choose another port, or stop the other program that uses it, then save.';
      if (!d.listening) return 'Not listening yet.';
      return 'Listening on UDP port ' + d.port + '. ' + (d.received ? count(d.received) + (d.received === 1 ? ' message' : ' messages') + ' received.' : 'Nothing received yet.');
    }
    function watch() {
      clearTimeout(oscTimer);
      oscTimer = setTimeout(function () {
        if (!body.isConnected) return;
        api('GET', '/api/osc').then(function (r) {
          var line = document.getElementById('oscline');
          if (r.ok && line && body.isConnected) { line.textContent = lineText(r.data); line.className = r.data.error ? 'hint warn' : 'state'; }
          if (r.ok && body.isConnected) oscFresh(r.data, draw);
          if (body.isConnected) watch();
        });
      }, 3000);
    }
    function draw(d, saved) {
      body.textContent = '';
      body.appendChild(h('div', { class: d.error ? 'hint warn' : 'state', id: 'oscline', text: lineText(d) }));
      // D83: on with every lock off. OSC has no login, and the roles and the guest lock do not apply to it.
      if (d.open) body.appendChild(h('div', { class: 'hint warn', id: 'oscopen', role: 'status', text: (d.open_text || 'OSC is open: anyone on this network can control the node. Switch on a lock.') +
        ' OSC has no login: with no lock on, any device on this network can play, stop, black out and move the picture, and the roles and the guest lock do not apply to it. The locks are below, under "Who may send".' }));
      var port = h('input', { class: 'text-input mono', id: 'oscport', type: 'number', min: 1024, max: 65535, value: oscForm.port === null ? d.port : oscForm.port });
      var allow = h('input', { class: 'text-input mono', id: 'oscallow', placeholder: '192.168.50.0/24', value: oscForm.allow === null ? d.allow.join(', ') : oscForm.allow });
      function nets() { return allow.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
      function changed() { return String(port.value) !== String(d.port) || nets().join() !== d.allow.join(); }
      var bar = saveBar('oscsave', 'Save changes', function () {
        api('POST', '/api/osc', { port: parseInt(port.value, 10), allow: nets() }).then(function (r) {
          if (!r.ok) return bar.say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
          oscForm = { port: null, allow: null };
          draw(r.data, true); say('Saved');
        });
      });
      function touch() { oscForm = { port: port.value, allow: allow.value }; bar.dirty(changed()); }
      [port, allow].forEach(function (el) { el.addEventListener('input', touch); });
      var adv = h('details', { class: 'fold', id: 'oscadv', open: oscAdv }, h('summary', { text: 'Advanced' }), h('div', { class: 'list sp' },
        labelled('Also accept from these networks', allow, 'Only private networks may send. Add your show network here if the sender is on another one. Separate several with commas.')));
      adv.addEventListener('toggle', function () { oscAdv = adv.open; });
      body.appendChild(labelled('UDP port', port, 'The port the other program sends to, with this node\'s address. 9876 unless it was changed here.'));
      body.appendChild(adv);
      body.appendChild(bar.el);
      bar.dirty(changed());
      if (saved) bar.result.textContent = 'Saved';
      body.appendChild(h('div', { class: 'hint', text: 'Shutdown and restart are never available over OSC.' }));
      if (d.senders) body.appendChild(oscWho(d, draw));
      oscStateDraw(d.feedback);
      watch();
    }
    api('GET', '/api/osc').then(function (r) {
      if (!body.isConnected) return;
      if (r.ok) draw(r.data); else { body.textContent = ''; body.appendChild(h('div', { class: 'hint', id: 'oscline', text: (r.data.error || 'Not available') + '. Open the page again in a moment.' })); }
    });
    return card;
  }
  // Who may send OSC (D78): three locks, each off until the owner switches it on, the senders seen lately and the
  // last messages. All of it belongs to the OSC page (oscCard draws it, and keeps the lists fresh while it is open).
  // Only a full-access device is sent the lists; the key is asked for when Show is pressed, and hides itself.
  var oscKeyTimer = null, oscLogOpen = false, OSC_KEY_SECONDS = 30;
  // D83: said beside the switch while the lock is on because the box put it on with the first switch-on of OSC.
  var OSC_PAIRED_DEFAULT = 'This lock came on with OSC, because OSC has no login of its own. What it asks of you: open the panel on the tablet and pair it once, as an Owner device (or choose "Owner and operator devices" below); then TouchOSC on that tablet may send. If the tablet\'s address changes, open the panel on it again. Switch the lock off here if you would rather use another one.';
  function oscWho(d, redraw) {
    function set(body) {
      api('POST', '/api/osc', body).then(function (r) {
        if (r.ok) { say('Saved'); return redraw(r.data); }
        say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
        api('GET', '/api/osc').then(function (g) { if (g.ok) redraw(g.data); });
      });
    }
    var box = h('div', { class: 'list sp oscwho', id: 'oscwho' },
      h('div', { class: 'switchlabel', text: 'Who may send' }),
      h('div', { class: 'hint', id: 'oscwhohint', text: 'Three locks; a message must pass every one that is on. None of them is encryption: OSC travels in the clear, and a device on this network can pretend to be another one. They keep out devices that are merely on the network.' }));
    // 1. the list of devices
    box.appendChild(toggle('osconly', 'Only these devices may send', d.only_on, function (v) { set({ only_on: v }); },
      'Only the addresses in this list, in place of every device on a private network.'));
    if (d.only_on && !d.only.length) box.appendChild(h('div', { class: 'hint warn', id: 'osconlyempty', text: 'Nobody may send yet. Send one message from your tablet, then press "Allow this one" beside it under Senders.' }));
    if (d.only.length) box.appendChild(h('div', { class: 'list', id: 'osconlylist' }, d.only.map(function (a) {
      return h('div', { class: 'item' }, h('span', { class: 'addr', text: a }),
        h('button', { class: 'btn small', text: 'Remove', 'aria-label': 'Remove ' + a, onclick: function () { set({ only: d.only.filter(function (x) { return x !== a; }) }); } }));
    })));
    // 2. a paired device
    box.appendChild(toggle('oscpaired', 'A sender must be a paired device', d.paired_on, function (v) { set({ paired_on: v }); },
      'Open the panel on the tablet once; then TouchOSC on the same tablet may send, for the hours set here. Removing the device under People and codes, or logging out on it, stops it at once.'));
    if (d.paired_default) box.appendChild(h('div', { class: 'hint', id: 'oscpaireddefault', text: OSC_PAIRED_DEFAULT }));
    if (d.paired_on) {
      var roles = h('select', { class: 'text-input', id: 'oscpairedroles', onchange: function () { set({ paired_roles: roles.value }); } },
        [['full', 'Owner devices only'], ['live', 'Owner and operator devices']].map(function (o) { return h('option', { value: o[0], text: o[1], selected: d.paired_roles === o[0] }); }));
      var hours = h('select', { class: 'text-input', id: 'oscpairedhours', onchange: function () { set({ paired_hours: parseInt(hours.value, 10) }); } },
        [1, 3, 6, 12, 24, 48, 72].concat([1, 3, 6, 12, 24, 48, 72].indexOf(d.paired_hours) < 0 ? [d.paired_hours] : []).map(function (n) { return h('option', { value: String(n), text: plural(n, 'hour'), selected: d.paired_hours === n }); }));
      box.appendChild(labelled('Which paired devices count', roles));
      box.appendChild(labelled('For how long after the panel was last used', hours,
        'Every device behind one address counts together (a phone hotspot, a router that shares one address), and an address that passes to another device still counts until the hours are over.'));
      box.appendChild(h('div', { class: 'state', id: 'oscpairednow', text: oscPairedText(d) }));
    }
    // 3. the key
    box.appendChild(toggle('osckey', 'A key in the address', d.key_on, function (v) { set({ key_on: v }); },
      'Every message must start with /k/ and the key, for example /k/<key>/mctl/stop. Anyone who can listen on this network can read the key from a single message, so it stops people who are merely on the network from poking the node, not someone who is capturing traffic.'));
    if (d.key_on) box.appendChild(oscKeyBox());
    // who sent, and what
    box.appendChild(h('div', { class: 'switchlabel', text: 'Senders in the last ten minutes' }));
    box.appendChild(h('div', { class: 'list', id: 'oscsenders' }));
    var log = h('details', { class: 'fold', id: 'osclog', open: oscLogOpen }, h('summary', { text: 'Last messages' }),
      h('div', { class: 'hint', text: 'The last 50, kept only until the panel restarts. Of a refused message only the sender and the reason are kept.' }),
      h('div', { class: 'list', id: 'oscmessages' }));
    log.addEventListener('toggle', function () { oscLogOpen = log.open; if (log.open) oscMessages(log); });
    box.appendChild(log);
    oscSenders(box.querySelector('#oscsenders'), d, set);
    if (oscLogOpen) oscMessages(log);
    box.set = set;
    // 4. the Owner's switch for text from a controller (D129): off unless switched on; not one of the three locks
    if (typeof d.graphics_text === 'boolean') box.appendChild(toggle('oscgfxtext', 'Controllers may push text', d.graphics_text, function (v) {
      api('POST', '/api/graphics/remote', { allow: v }).then(function (r) {
        if (r.ok) say('Saved'); else say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
        api('GET', '/api/osc').then(function (g) { if (g.ok) redraw(g.data); });
      });
    }, 'Off unless you switch it on. With it on, a device that passes the locks above can put words on the screen with /mctl/graphic/N/text and /send. Showing, hiding and Hide all over OSC do not need it.'));
    return box;
  }
  function oscPairedText(d) {
    var v6 = (d.paired_v6 || []).length ? ' A paired device reached the panel over IPv6 (' + d.paired_v6.join(', ') + '); the receiver listens on IPv4 only: open the panel by the node\'s IPv4 address.' : '';
    return (d.paired_now.length ? 'Counts now: ' + d.paired_now.join(', ') + '.' : 'No paired device counts now. Open the panel on the tablet that sends.') + v6;
  }
  function oscSenders(el, d, set) {
    var same = JSON.stringify([d.senders, d.only, d.refused]);
    if (el.getAttribute('data-same') === same) return;      // nothing new: the buttons stay where a finger may be
    el.setAttribute('data-same', same);
    el.textContent = '';
    if (!d.senders.length) el.appendChild(h('div', { class: 'hint', id: 'oscnosenders', text: 'Nobody has sent anything in the last ten minutes. Press a button in your layout and its address appears here.' }));
    d.senders.forEach(function (x) {
      var listed = d.only.indexOf(x.address) >= 0;
      var what = x.accepted ? plural(x.messages, 'message') + ', the last one ' + x.last + (x.why ? ' (' + x.why + ')' : '') + '.'
        : 'Refused: ' + x.why + ' (' + plural(x.refused, 'time') + ').' + (x.messages ? ' Before that ' + plural(x.messages, 'message') + ' let in.' : '');
      el.appendChild(h('div', { class: 'item lrow oscsender', 'data-id': x.address },
        h('div', { class: 'lhead' }, h('div', { class: 'lname mono', text: x.address }),
          h('div', { class: x.accepted ? 'state' : 'hint warn', text: what }),
          x.wrong_keys ? h('div', { class: 'hint oscwrong', text: plural(x.wrong_keys, 'wrong key') + ' from this address.' }) : null,
          listed || x.panel ? null : h('div', { class: 'hint oscnopanel', text: 'No panel device here, check before allowing.' })),
        h('div', { class: 'row lacts' }, listed ? h('span', { class: 'hint', text: 'In the list' })
          : h('button', { class: 'btn small', text: 'Allow this one', 'aria-label': 'Allow ' + x.address, disabled: d.only.length >= 16,
            onclick: function () { set({ only: d.only.concat([x.address]) }); } }))));
    });
    if (d.refused) el.appendChild(h('div', { class: 'hint', id: 'oscrefused', text: plural(d.refused, 'packet') + ' refused since the panel started.' }));
  }
  function oscMessages(log) {
    api('GET', '/api/osc/messages').then(function (r) {
      var el = log.querySelector('#oscmessages');
      if (!r.ok || !el || !log.isConnected) return;
      el.textContent = '';
      if (!r.data.messages.length) el.appendChild(h('div', { class: 'hint', text: 'Nothing yet.' }));
      r.data.messages.forEach(function (m) {
        el.appendChild(h('div', { class: 'item oscmsg' },
          h('span', { class: 'addr', text: new Date(m.at * 1000).toLocaleTimeString() + '  ' + m.from }),
          h('span', { class: 'addr', text: m.address || '(not kept)' }),
          h('span', { class: m.ok ? 'state' : 'hint', text: (m.ok ? 'Done' : m.address ? 'Let in: ' + m.why : 'Refused: ' + m.why) + (m.count > 1 ? ', ' + m.count + ' times' : '') })));
      });
    });
  }
  // Called every few seconds while the page is open: the lists change by themselves, the switches do not.
  function oscFresh(d, redraw) {
    var who = document.getElementById('oscwho'), el = document.getElementById('oscsenders'), now = document.getElementById('oscpairednow'), log = document.getElementById('osclog');
    if (!who || !el || !d.senders) return;
    oscSenders(el, d, who.set);
    if (now) now.textContent = oscPairedText(d);
    if (log && log.open) oscMessages(log);
    oscStateDraw(d.feedback);
  }
  // "Send state back" (D82): the box tells the devices the Owner names what is really playing. The Owner's card only
  // (the server sends `feedback` to nobody else). Off by default; nothing here is added by a packet: "Use the device
  // that is sending now" fills the address into the form, and the Owner presses Add.
  var oscStateForm = { name: '', address: '', port: '' };
  var OSC_STATE_WHY = 'Off unless you switch it on. With it on, the node tells the devices below what is really playing (the clip and its pad, fade, blackout, the levels, the shader), so a TouchOSC layout shows the truth whoever acted. It is off by default because a node that answers over the network could be made to send at someone else. So it sends only to the devices you add here, on the node\'s own network, at a small fixed rate, and never as an answer to anybody else. No PIN, code or key is ever in it. Clip names are, and OSC is not encrypted.';
  function oscStateCard() {
    return h('div', { class: 'card oscstate', id: 'oscstatecard', hidden: true }, h('h2', { text: 'Send state back' }),
      h('div', { class: 'list sp', id: 'oscstatebody' }));
  }
  function oscStatePost(body) {
    api('POST', '/api/osc/feedback', body).then(function (r) {
      if (r.ok) { say('Saved'); if (body.add) oscStateForm = { name: '', address: '', port: '' }; return oscStateDraw(r.data, true); }
      say((r.data.error || 'Could not save') + '. Nothing was changed.', true);
      api('GET', '/api/osc').then(function (g) { if (g.ok) oscStateDraw(g.data.feedback, true); });
    });
  }
  function oscStateAge(t, on) {
    if (t.why) return t.why.charAt(0).toUpperCase() + t.why.slice(1) + '.';
    if (t.last_sent === null || t.last_sent === undefined) return on ? 'Nothing sent yet.' : 'Nothing is sent while this is off.';
    return 'Last sent ' + (t.last_sent < 5 ? 'just now' : t.last_sent < 60 ? t.last_sent + ' seconds ago' : agoWords(t.last_sent)) + '.';
  }
  function oscStateRows(el, f) {
    el.textContent = '';
    if (!f.targets.length) el.appendChild(h('div', { class: 'hint', id: 'oscstatenone', text: 'No device yet: the node sends its state to nobody.' }));
    f.targets.forEach(function (t) {
      el.appendChild(h('div', { class: 'item lrow oscstaterow', 'data-id': t.address + ':' + t.port },
        h('div', { class: 'lhead' }, h('div', { class: 'lname', text: t.name }),
          h('div', { class: 'addr mono', text: t.address + ' port ' + t.port }),
          h('div', { class: t.why ? 'hint warn' : 'state', text: oscStateAge(t, f.on && f.sending) })),
        h('div', { class: 'row lacts' }, h('button', { class: 'btn small', text: 'Remove', 'aria-label': 'Remove ' + t.name,
          onclick: function () { oscStatePost({ remove: { address: t.address, port: t.port } }); } }))));
    });
  }
  function oscStateAdd(f) {
    function input(id, key, attrs) {
      var el = h('input', Object.assign({ class: 'text-input', id: id, value: oscStateForm[key] }, attrs));
      el.addEventListener('input', function () { oscStateForm[key] = el.value; });
      return el;
    }
    var name = input('oscstatename', 'name', { maxlength: 32, placeholder: 'Desk tablet' });
    var address = input('oscstateaddr', 'address', { class: 'text-input mono', maxlength: 15, placeholder: '192.168.1.50', inputmode: 'decimal' });
    var port = input('oscstateport', 'port', { class: 'text-input mono', type: 'number', min: 1024, max: 65535, placeholder: '9000' });
    var full = f.targets.length >= f.max, filled = h('div', { class: 'hint', id: 'oscstateused', hidden: true });
    var use = h('button', { class: 'btn grow', id: 'oscstateuse', text: 'Use the device that is sending now', disabled: !f.sender || full, onclick: function () {
      address.value = oscStateForm.address = f.sender;
      filled.hidden = false;
      filled.textContent = 'Filled in ' + f.sender + ', the last device whose message was let in. Check it is the tablet\'s own address (TouchOSC shows it in its connection settings), type its receive port and a name, then press Add. Nothing was added yet.';
    } });
    var add = h('button', { class: 'btn primary grow', id: 'oscstateadd', text: 'Add this device', disabled: full, onclick: function () {
      oscStatePost({ add: { name: name.value.trim(), address: address.value.trim(), port: parseInt(port.value, 10) || 0 } });
    } });
    return h('div', { class: 'list sp', id: 'oscstateform' },
      labelled('Name', name, 'Your own word for the device, shown in this list only. It is never sent.'),
      labelled('Address', address, 'The tablet\'s own IPv4 address on the node\'s network. Give the tablet a fixed address in the router.'),
      labelled('Receive port', port, 'The port TouchOSC listens on (its connection settings, "Receive port"), 1024 or higher. Not the port it sends to.'),
      h('div', { class: 'row wrap' }, use, add), filled,
      full ? h('div', { class: 'hint', id: 'oscstatefull', text: 'The list is full (' + f.max + ' devices). Remove one to add another.' }) : null);
  }
  function oscStateDraw(f, force) {
    var card = document.getElementById('oscstatecard'), body = document.getElementById('oscstatebody');
    if (!card || !body) return;
    card.hidden = !f;
    if (!f) return;
    var rows = document.getElementById('oscstatelist');
    var same = JSON.stringify([f.on, f.max, f.sender, f.targets.map(function (t) { return [t.name, t.address, t.port]; })]);
    if (rows && !force && body.getAttribute('data-same') === same) return oscStateRows(rows, f);     // only the ages are new: the form stays under the finger
    body.setAttribute('data-same', same);
    body.textContent = '';
    body.appendChild(toggle('oscstate', 'Send state back', f.on, function (v) { oscStatePost({ on: v }); }, OSC_STATE_WHY));
    if (f.on && !f.targets.length) body.appendChild(h('div', { class: 'hint warn', id: 'oscstateempty', text: 'It is on, and nothing is sent: add a device below.' }));
    body.appendChild(h('div', { class: 'switchlabel', text: 'Devices that are sent the state' }));
    rows = h('div', { class: 'list', id: 'oscstatelist' });
    oscStateRows(rows, f);
    body.appendChild(rows);
    body.appendChild(oscStateAdd(f));
  }
  function oscKeyBox() {
    var out = h('div', { class: 'addr osckeyout', id: 'osckeyout', hidden: true }), where = h('div', { class: 'hint', id: 'osckeywhere', hidden: true });
    var show = h('button', { class: 'btn grow', id: 'osckeyshow', text: 'Show the key', onclick: function () { if (out.hidden) ask({}); else hide(); } });
    function hide() { clearTimeout(oscKeyTimer); out.textContent = ''; where.textContent = ''; out.hidden = where.hidden = true; show.textContent = 'Show the key'; }
    function ask(body) {
      api('POST', '/api/osc/key', body).then(function (r) {
        if (!r.ok) return say((r.data.error || 'Could not show the key') + '.', true);
        out.textContent = r.data.prefix; out.hidden = where.hidden = false; show.textContent = 'Hide the key';
        where.textContent = 'In TouchOSC, put it at the front of every address in the layout: ' + r.data.example + ' in place of /mctl/stop (in each control\'s OSC message, or once with a script that adds it). It hides itself after ' + OSC_KEY_SECONDS + ' seconds.';
        if (body.new) say('A new key is made. The old one no longer works.');
        clearTimeout(oscKeyTimer);
        oscKeyTimer = setTimeout(hide, OSC_KEY_SECONDS * 1000);
      });
    }
    var fresh = h('button', { class: 'btn', id: 'osckeynew', text: 'Make a new key', onclick: function () {
      confirmRow('Make a new key? The old one stops working at once, and every address in the layout needs the new one.', 'Make a new key', 'Keep this one', function () { ask({ new: true }); }, fresh);
    } });
    return h('div', { class: 'list sp', id: 'osckeybox' }, h('div', { class: 'row wrap' }, show, fresh), out, where);
  }
  // A theme may name a style (D54): one of the few looks app.css has a block for. The name goes on the root element,
  // where the server also writes it into the page, and only a name from this list is ever put there; anything else
  // gives the default look. With a style that has a colour per area, the root also says which area is open.
  var STYLES = ['signal'];
  function chosenTheme() { return S.themes.filter(function (x) { return S.theme && x.id === S.theme.name; })[0] || null; }
  function markLook() {
    var root = document.documentElement, th = chosenTheme();
    if (!S.themes.length) return;                 // not read yet (the connect screen): what the server wrote stays
    var style = th && STYLES.indexOf(th.style) >= 0 ? th.style : null;
    if (style) root.setAttribute('data-style', style); else root.removeAttribute('data-style');
    // light or dark, from the look's page colour: what is drawn in shade (the strip's shadow) is gentler on a light page
    var bg = th && th.look && th.look.tokens && /^#([0-9a-f]{6})$/i.exec(th.look.tokens.bg || '');
    if (bg) {
      var n = parseInt(bg[1], 16), lum = (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
      root.setAttribute('data-tone', lum > 0.5 ? 'light' : 'dark');
    } else root.removeAttribute('data-tone');
  }
  // A style that draws a slider itself needs to know how full it is: --fill on each slider, from its value. Set
  // through the script (the policy allows that, not a style attribute) in the same turn as the value: on every
  // input, where the poll writes the position in the clip (patchLive), and whenever a part of the page is drawn
  // again (boot's observer), so that a slider is never painted with the fill of a moment ago. The cards that move
  // a slider in place when the box says so (effects.js, shaders.js: apply and reset) write the number beside it in
  // the same turn, and the observer sees that; a slider written in place with nothing else drawn must call this
  // itself, as patchLive does. The clock four times a second is only a net under these. The default look does nothing.
  function fillRanges() {
    // (in the default look only the place in the clip, which is a bar of the stylesheet's own along the strip's edge)
    var rs = document.querySelectorAll(document.documentElement.hasAttribute('data-style') ? 'input[type=range]' : '#seek');
    for (var i = 0; i < rs.length; i++) {
      var r = rs[i], min = r.min === '' ? 0 : parseFloat(r.min), max = r.max === '' ? 100 : parseFloat(r.max), v = parseFloat(r.value);
      var part = max > min && isFinite(v) ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0;
      var fill = (Math.round(part * 1000) / 10) + '%';
      if (r.getAttribute('data-fill') !== fill) { r.setAttribute('data-fill', fill); r.style.setProperty('--fill', fill); }
    }
  }
  // Which of the five colours of a look the open screen wears (D54, D65): Play is "clips", Shape "mix", Room "room",
  // Setup "system", and the Shaders screen keeps its own, "shaders". A theme knows these five names and no others.
  var AREA_COLOUR = { now: 'system', play: 'clips', shape: 'mix', room: 'room', setup: 'system' };
  function markArea() {
    var key = S.device ? screenKey() : null;
    // (the Shaders screen wears its colour while it is the one screen on the page; as a column of Play's desk it
    // wears it inside the column, by the stylesheet, and the area keeps Play's)
    var desk = app.querySelector('main.ws > .desk');
    var beside = !!desk && Array.prototype.filter.call(desk.children, colShown).length > 1;
    var area = !key ? null : key === 'play/shaders' && !beside ? 'shaders' : AREA_COLOUR[key.split('/')[0]];
    if (area) document.documentElement.setAttribute('data-area', area); else document.documentElement.removeAttribute('data-area');
  }
  // A small picture of a look, drawn from its own tokens (the page, a surface, the colour of each part of the panel, a
  // title in its font and case, a button and a state chip), so a look can be judged before it is tapped. Every value
  // is set through the script (the policy allows that, not a style attribute), a colour only if it is #rrggbb, a font
  // only from this list: nothing of a theme file is ever written into the page as text of a style.
  var LOOK_FONTS = { archivo: '"Archivo", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    'jetbrains-mono': '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace' };
  var LOOK_AREAS = ['room', 'shaders', 'clips', 'mix', 'system'];
  function lookColour(c, fallback) { return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback; }
  function lookNumber(v, low, high, fallback) { return typeof v === 'number' && isFinite(v) ? Math.max(low, Math.min(high, v)) : fallback; }
  function lookLum(c) {
    var v = [1, 3, 5].map(function (i) { var x = parseInt(c.slice(i, i + 2), 16) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function lookOn(c, a, b) {       // of a and b, the one that reads better on c (as the box works out the text on an area)
    var l = lookLum(c), ra = (Math.max(l, lookLum(a)) + 0.05) / (Math.min(l, lookLum(a)) + 0.05), rb = (Math.max(l, lookLum(b)) + 0.05) / (Math.min(l, lookLum(b)) + 0.05);
    return ra >= rb ? a : b;
  }
  // An accent may be chosen only where it can be read: the box refuses one that, written on the page or on a surface
  // of the look in use, is under 4.5 to 1 (themes.accent_problems), so only the swatches that pass are offered.
  function lookRatio(a, b) { var x = lookLum(a), y = lookLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function accentsFor(th) {
    var tk = th && th.look && th.look.tokens;
    if (!tk || !lookColour(tk.bg, null) || !lookColour(tk.cd, null)) return [];
    return ACCENTS.filter(function (c) {
      var on = lookRatio(c, '#000000') >= lookRatio(c, '#ffffff') ? '#000000' : '#ffffff';
      if (lookRatio(c, on) < 4.5) return false;
      return th.style !== 'default' || (lookRatio(c, tk.bg) >= 4.5 && lookRatio(c, tk.cd) >= 4.5);
    });
  }
  function lookTile(th, chosen, onPick) {
    var look = th.look || {}, tk = look.tokens || {}, areas = look.areas || {}, states = look.states || {}, d = look.design || null;
    var bg = lookColour(tk.bg, '#121214'), cd = lookColour(tk.cd, '#1c1c20'), fg = lookColour(tk.fg, '#f2f1ec'), ln = lookColour(tk.ln, fg);
    var ac = lookColour(areas.room, lookColour(tk.ac, fg)), on = areas.room ? lookOn(ac, bg, fg) : lookColour(tk.on, bg);
    var chipBg = lookColour(states.active, cd), chipFg = states.active ? lookOn(chipBg, bg, fg) : fg;
    var radius = d ? lookNumber(d.radius_control, 0, 24, 0) : 6, panel = d ? lookNumber(d.radius_panel, 0, 24, 0) : 6, rule = d ? lookNumber(d.border_width, 0, 4, 3) : 1.5;
    var art = h('span', { class: 'lt-art' });
    art.style.background = bg; art.style.color = fg; art.style.borderRadius = Math.min(panel, 14) + 'px';
    var strip = h('span', { class: 'lt-areas' });
    (th.areas ? LOOK_AREAS.map(function (a) { return lookColour(areas[a], null); }).filter(Boolean) : [ac]).forEach(function (c) {
      var block = h('i'); block.style.background = c; strip.appendChild(block);
    });
    var title = h('span', { class: 'lt-title', text: 'Room' });
    if (d) {
      title.style.fontFamily = Object.prototype.hasOwnProperty.call(LOOK_FONTS, d.font_title) ? LOOK_FONTS[d.font_title] : LOOK_FONTS.system;
      title.style.fontWeight = String(lookNumber(d.title_weight, 400, 900, 900));
      if (d.title_case === 'capitals') { title.style.textTransform = 'uppercase'; title.style.letterSpacing = '.04em'; }
    }
    var surface = h('span', { class: 'lt-surface' });
    surface.style.background = cd; surface.style.borderRadius = Math.min(panel, 10) + 'px';
    var btn = h('span', { class: 'lt-btn', text: 'Play' });
    var outlined = d && d.primary === 'outlined';
    btn.style.background = outlined ? 'transparent' : ac; btn.style.color = outlined ? fg : on;
    btn.style.border = Math.max(rule, outlined ? 1 : 0) + 'px solid ' + (outlined ? fg : ac); btn.style.borderRadius = Math.min(radius, 12) + 'px';
    var chip = h('span', { class: 'lt-chip', text: 'Active' });
    chip.style.background = chipBg; chip.style.color = chipFg; chip.style.borderRadius = (d ? Math.min(radius, 12) : 10) + 'px';
    if (!states.active) chip.style.border = '1px solid ' + ln;
    if (d) [btn, chip].forEach(function (el) { el.style.fontFamily = Object.prototype.hasOwnProperty.call(LOOK_FONTS, d.font_text) ? LOOK_FONTS[d.font_text] : LOOK_FONTS.system; });
    surface.appendChild(btn); surface.appendChild(chip);
    art.appendChild(strip); art.appendChild(title); art.appendChild(surface);
    return h('button', { class: 'looktile' + (chosen ? ' on' : ''), 'data-theme': th.id, 'data-mine': th.source === 'addon' ? '1' : false, 'aria-pressed': chosen ? 'true' : 'false', onclick: onPick },
      art, h('span', { class: 'lt-name' }, h('span', { class: 'lt-label', text: th.name }),
        th.source === 'addon' ? h('span', { class: 'lt-mine', text: 'yours' }) : null, chosen ? h('span', { class: 'lt-inuse', text: 'in use' }) : null));
  }
  var lookNote = { text: '', err: false };      // what adding, saving or removing a theme said; survives the redraw
  var THEME_BYTES = 16 * 1024;                  // themes.MAX_FILE: the box refuses more, and so nothing larger is read here
  function appearanceCard() {
    var t = S.theme || {};
    var fresh = function () {
      // The new look's colours arrive with the stylesheet, after this redraw: what the script draws in them (the
      // mapping display) is told when it has loaded, and draws again ('mctl-look').
      var link = document.querySelector('link[href^="/theme.css"]');
      link.addEventListener('load', function () { window.dispatchEvent(new Event('mctl-look')); }, { once: true });
      link.setAttribute('href', '/theme.css?v=' + Date.now());
      markLook();
      render();
      fillRanges();
    };
    var note = function (text, isErr) { lookNote = { text: text || '', err: !!isErr }; sayAt(document.getElementById('themeresult'), lookNote.text, lookNote.err); };
    var apply = function (name, accent) {
      act('POST', '/api/theme', { name: name, accent: accent }, function (d) {
        S.theme = d.theme; S.accentDropped = '';
        lookNote = { text: '', err: false };
        fresh();
      });
    };
    var now = chosenTheme();
    var pick = h('input', { type: 'file', id: 'themepick', accept: '.json,application/json', hidden: true });
    pick.addEventListener('change', function () {
      var f = pick.files && pick.files[0];
      pick.value = '';
      if (!f) return;
      if (f.size > THEME_BYTES) return note(f.name + ' is too large for a theme (at most 16 KB). Choose a theme file: a small .json file saved from this page or made with tools/figma-theme.py.', true);
      var reader = new FileReader();
      reader.onerror = function () { note('Could not read ' + f.name + '.', true); };
      reader.onload = function () {
        api('POST', '/api/theme/add', { file: String(reader.result) }).then(function (r) {
          if (!r.ok) return note((r.data.error || 'The theme was not added (HTTP ' + r.status + ')') + '. Nothing was changed.', true);
          S.themes = r.data.available; S.themeSkipped = r.data.skipped || [];
          lookNote = { text: (r.data.replaced ? 'Replaced your theme ' : 'Added ') + r.data.name + '.' + (S.theme && S.theme.name === r.data.added ? '' : ' Tap it to use it.')
            + (r.data.warnings || []).map(function (w) { return ' Note: ' + w + '.'; }).join(''), err: false };
          fresh();
          say(lookNote.text);
        });
      };
      reader.readAsText(f);
    });
    var yours = S.themes.filter(function (th) { return th.source === 'addon'; });
    return h('div', { class: 'card', id: 'lookcard' }, h('h2', { text: 'Appearance' }),
      h('div', { class: 'row wrap', id: 'lookthemes' }, S.themes.map(function (th) {
        // the accent goes with the look only where that look can carry it (the box would refuse it otherwise)
        return lookTile(th, th.id === t.name, function () { apply(th.id, t.accent && accentsFor(th).indexOf(t.accent) >= 0 ? t.accent : null); });
      })),
      now && now.areas ? h('div', { class: 'hint', id: 'lookareas', text: now.name + ' gives each part of the panel its own colour (Room, Shaders, clips, Mix, System), so there is no accent to choose.' }) : [
        h('div', { class: 'k', text: 'Accent' }),
        h('div', { class: 'swatches' },
          h('button', { class: 'btn small', text: 'Default', onclick: function () { apply(t.name, null); } }),
          accentsFor(now).map(function (c) {
            var sw = h('button', { class: 'swatch' + (t.accent === c ? ' cur' : ''), 'aria-label': 'Accent ' + c, onclick: function () { apply(t.name, c); } });
            sw.style.background = c;
            return sw;
          })),
        S.accentDropped ? h('div', { class: 'hint warn', id: 'accentdropped', text: S.accentDropped + '. Tap Default, or another accent.' }) : null],
      h('h2', { text: 'Your own themes' }),
      h('div', { class: 'hint', id: 'themehint', text: 'A theme is a small file of colours, shapes and type. Save a look as a file to start from, change it (by hand, or from Figma), and add it here. It travels in a settings file.' }),
      pick,
      h('div', { class: 'row wrap', id: 'themeacts' },
        h('button', { class: 'btn on pri grow', id: 'themeadd', text: 'Add a theme', onclick: function () { pick.click(); } }),
        h('button', { class: 'btn grow', id: 'themesave', text: 'Save this look as a file', onclick: function () {
          act('POST', '/api/theme/export', {}, function (d) { saveFile(d.name, d.file); note('Saved ' + d.name + '.' + (d.note ? ' ' + d.note : '')); });
        } })),
      h('div', { class: 'msg inmsg' + (lookNote.err ? ' err' : ''), id: 'themeresult', role: 'status', text: lookNote.text }),
      (S.themeSkipped || []).length ? h('div', { class: 'hint warn', id: 'themeskipped', text: (S.themeSkipped.length === 1 ? 'One theme file on this node could not be used: ' : S.themeSkipped.length + ' theme files on this node could not be used: ')
        + S.themeSkipped.map(function (k) { return k.file + ': ' + k.why; }).join('. ') + '.' }) : null,
      yours.length ? h('div', { class: 'list', id: 'themelist' }, yours.map(function (th) {
        return h('div', { class: 'item' }, h('span', { class: 'lname', text: th.name }),
          h('div', { class: 'row' }, h('button', { class: 'btn small del', 'data-remove': th.id, 'aria-label': 'Remove the theme ' + th.name, text: 'Remove', onclick: function (e) {
            confirmRow('Remove the theme ' + th.name + ' from this node?' + (th.id === t.name ? ' It is the look in use: the panel goes back to Dark stage.' : ''), 'Remove', 'Keep it', function () {
              api('POST', '/api/theme/remove', { id: th.id }).then(function (r) {
                if (!r.ok) return note((r.data.error || 'The theme was not removed') + '.', true);
                S.theme = r.data.theme; S.themes = r.data.available; S.themeSkipped = r.data.skipped || []; S.accentDropped = '';
                lookNote = { text: 'Removed ' + th.name + '.', err: false };
                fresh();
                say(lookNote.text);
              });
            }, e.currentTarget);
          } })));
      })) : null);
  }
  var accessForm = { pin: false, view: true, live: false, seconds: 300, minutes: 60 };  // survives redraws
  var accessTimer = null;
  // One vocabulary for the three kinds of access, wherever the panel names them.
  // The one place the three roles are named (D80). The stored ids stay view, live and full.
  function roleName(r) { return r === 'view' ? 'Guest (can watch)' : r === 'live' ? 'Operator (runs the room)' : 'Owner (everything)'; }
  var LOCKED_TEXT = 'The room is locked for a show: you can watch';
  var JOIN_MINUTES = [[15, '15 minutes'], [60, '1 hour'], [120, '2 hours']];       // how long a new code works; what a presenter may choose (auth.py)
  var PIN_SHOW_MS = 12000;         // how long the owner PIN stays on the screen after Show (D77)
  var SHOW_SECONDS = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour']];
  // "Let someone in": codes people join with, and putting them on the room screen. `all`: the owner's page, with the
  // presenter code and the PIN too. Without it only the guest code, which is all a presenter may handle (the server
  // decides that; this only leaves out what would be refused). Also used on the Room screen.
  function letSomeoneIn(all) {
    var live = h('div', { class: 'list', id: 'accesslive' });
    var last = null;
    var qrOf = {};       // role -> { code, n }: the QR picture is asked for again only when the code changed (the code itself is never put in an address)
    function left(sec) { var m = Math.floor(sec / 60), s2 = sec % 60; return m + ':' + (s2 < 10 ? '0' : '') + s2; }
    function chooser(id, label, options, value, set) {
      var sel = h('select', { class: 'text-input', id: id }, options.map(function (o) { return h('option', { value: o[0], text: o[1], selected: o[0] === value }); }));
      sel.addEventListener('change', function () { set(parseInt(sel.value, 10)); });
      return h('div', { class: 'chooser' }, h('label', { class: 'field', for: id, text: label }), sel);
    }
    function send(path, body, said) {
      return api('POST', path, body).then(function (r) {
        if (!live.isConnected) return;
        if (!r.ok) { say(r.data.error || 'Something went wrong', true); return refresh(true); }
        say(said || '');
        drawLive(r.data);
      });
    }
    function make(role, control) {
      var existing = last && last.codes.filter(function (c) { return c.role === role; })[0];
      var time = JOIN_MINUTES.filter(function (o) { return o[0] === accessForm.minutes; })[0][1];
      function go(replace) { send('/api/access/code', { role: role, minutes: accessForm.minutes, replace: replace }, roleName(role) + ' code made. It works for ' + time + '.'); }
      if (!existing) return go(false);
      confirmRow((existing.by === 'owner' && !can('full') ? 'The owner made the code that is active. ' : '') + 'Make a new code? The one that is active stops working.',
        'New code', 'Keep it', function () { go(true); }, control);
    }
    function drawLive(d) {
      last = d;
      if (all && controllerCodeDraw) controllerCodeDraw(d.controller);
      live.textContent = '';
      var scr = d.screen, codes = d.codes.filter(function (c) { return all || c.role === 'view'; });
      live.appendChild(h('div', { class: 'hint', id: 'accesshint', text: all ?
        'A code lets someone open this panel on their own phone, by typing it or scanning its QR code. It stops working by itself.' :
        'A guest code lets someone open this panel on their own phone as ' + roleName('view') + ': they see what plays, and while guest controls are open they can choose what plays and switch the projectors. It stops working by itself.' }));
      live.appendChild(chooser('joinminutes', 'A new code works for', JOIN_MINUTES, accessForm.minutes, function (v) { accessForm.minutes = v; }));
      live.appendChild(h('div', { class: 'row wrap' },
        h('button', { class: 'btn on pri small', id: 'newguest', text: 'Guest code', onclick: function (e) { make('view', e.target); } }),
        all ? h('button', { class: 'btn small', id: 'newpresenter', text: 'Operator code', onclick: function (e) { make('live', e.target); } }) : null,
        all ? h('button', { class: 'btn small', id: 'printsheet', text: 'Print access sheet', onclick: function () { printSheet(d); } }) : null));
      if (!codes.length) live.appendChild(h('div', { class: 'hint', id: 'nocodes', text: all ? 'No code is active.' : 'No guest code is active.' }));
      codes.forEach(function (c) {
        var byOwner = c.by === 'owner' && !can('full');
        if (!qrOf[c.role] || qrOf[c.role].code !== c.code) qrOf[c.role] = { code: c.code, n: Date.now() };
        live.appendChild(h('div', { class: 'item join-code', 'data-role': c.role },
          h('span', {}, roleName(c.role), h('br'), h('span', { class: 'mono big-code', text: c.code }), h('br'),
            h('span', { class: 'hint', text: 'Works for ' + left(c.seconds_left) + ' more, ' + plural(c.uses_left, 'use') + ' left' + (byOwner ? '. Made by the owner.' : '') })),
          h('img', { class: 'qr', alt: 'QR code for the ' + roleName(c.role) + ' code', src: '/api/qr.svg?for=' + c.role + '&t=' + qrOf[c.role].n }),
          h('button', { class: 'btn small endcode', text: 'End this code', 'aria-label': 'End the ' + roleName(c.role) + ' code', onclick: function (e) {
            confirmRow((byOwner ? 'The owner made this code. ' : '') + 'End this code? Nobody else can join with it. People who already joined stay.',
              'End this code', 'Keep it', function () { send('/api/access/cancel', { role: c.role }, 'The code is ended.'); }, e.target);
          } })));
      });
      if (d.screen_available) {
        var shown = scr.items.filter(function (i) { return i !== 'address'; }).map(function (i) { return i === 'pin' ? 'the ' + roleName('full') + ' PIN' : 'the ' + roleName(i) + ' code'; });
        live.appendChild(h('div', { class: 'field', text: 'On the room screen' }));
        live.appendChild(h('div', { class: 'hint', id: 'accessscreenline', text: scr.showing ? 'On the room screen now: ' + (shown.join(', ') || 'the address') + '. Hides in ' + left(scr.seconds_left) + '.' :
          scr.other ? 'Something else is on the room screen, put there by the owner. The guest code can be shown when that is gone.' : 'Nothing on the room screen.' }));
        if (all) [['pin', roleName('full') + ': the PIN, as text'], ['view', roleName('view') + ': code and QR'], ['live', roleName('live') + ': code and QR']].forEach(function (it) {
          live.appendChild(toggle('show-' + it[0], it[1], accessForm[it[0]], function (v) { accessForm[it[0]] = v; }));
        });
        var canShow = all || !scr.other;
        if (canShow) live.appendChild(chooser('showsecs', 'Show it for', SHOW_SECONDS, accessForm.seconds, function (v) { accessForm.seconds = v; }));
        live.appendChild(h('div', { class: 'row wrap' },
          canShow ? h('button', { class: 'btn on pri small', id: 'showaccess', text: scr.showing ? 'Show again' : 'Show on the room screen', onclick: function (e) {
            var items = all ? ['pin', 'view', 'live'].filter(function (i) { return accessForm[i]; }) : ['view'];
            if (!items.length) return say('Choose what to show.', true);
            function show() { send('/api/access/screen', { show: true, items: items, seconds: accessForm.seconds }, 'On the room screen.'); }
            if (all && accessForm.pin) return confirmRow('Show the ' + roleName('full') + ' PIN on the room screen? Anyone who can see the screen can then pair with everything allowed.',
              'Show the PIN', 'Do not show it', show, e.currentTarget);
            // No guest code yet: make it first, for the time chosen above (a code the box makes for a show lasts
            // as long as the show, which is not what was chosen). 409: someone made one meanwhile; show that one.
            if (all || codes.length) return show();
            api('POST', '/api/access/code', { role: 'view', minutes: accessForm.minutes, replace: false }).then(function (r) {
              if (!live.isConnected) return;
              if (!r.ok && r.status !== 409) { say(r.data.error || 'Something went wrong', true); return refresh(true); }
              show();
            });
          } }) : null,
          scr.showing ? h('button', { class: 'btn small', id: 'hideaccess', text: 'Take it off the room screen', onclick: function () {
            send('/api/access/screen', { show: false }, 'Taken off the room screen.');
          } }) : null));
      }
      clearTimeout(accessTimer);
      // also while codes from a controller are on: one can appear on the display with nobody touching this page
      if (scr.showing || scr.other || d.codes.length || (all && d.controller && d.controller.enabled)) accessTimer = setTimeout(function () { if (live.isConnected) refresh(); }, 5000);
    }
    function refresh(force) {
      // The check is after the answer arrives: on the first call the part is not on the page yet.
      api('GET', '/api/access').then(function (r) {
        if (!live.isConnected) return;
        var a = document.activeElement;
        if (!force && last && (live.querySelector('#confirmrow') || (a && live.contains(a) && a.tagName === 'SELECT'))) {     // a question is open, or a choice is being made: look again later
          clearTimeout(accessTimer);
          accessTimer = setTimeout(function () { if (live.isConnected) refresh(); }, 5000);
          return;
        }
        if (r.ok) drawLive(r.data);
        else { live.textContent = ''; live.appendChild(h('div', { class: 'hint', text: r.data.error || 'Not available' })); }
      });
    }
    refresh();
    return live;
  }
  // A code from a controller (D61): the two switches, what the box did, and End. The card never has the digits: they
  // are on the box's display only. It is drawn from the same answer as "Let someone in" (GET /api/access), which
  // carries `controller` for the owner; the function below is called with it each time that answer arrives.
  var controllerCodeDraw = null;
  function agoWords(sec) { return sec < 60 ? 'just now' : sec < 3600 ? plural(Math.floor(sec / 60), 'minute') + ' ago' : plural(Math.floor(sec / 3600), 'hour') + ' ago'; }
  function controllerCodeCard() {
    var card = h('div', { class: 'card', id: 'ctlcodecard' }, h('h2', { text: 'A code from a controller' }));
    var body = h('div', { class: 'list', id: 'ctlcodebody' });
    var KIND = { join: 'join', owner: 'owner' };       // the join kind pairs a guest or an operator: the owner's choice below
    var HOW = { used: 'used', expired: 'ran out unused', 'pressed again': 'hidden at the controller', cancelled: 'ended from the panel',
      replaced: 'replaced by a newer one', 'switched off': 'ended when the switch went off', 'not shown': 'the display could not show it' };
    function send(change, said, sw) {
      api('POST', '/api/access/controller', change).then(function (r) {
        if (!card.isConnected) return;
        if (!r.ok) { say(r.data.error || 'Something went wrong', true); if (sw) sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true'); return; }
        say(said);
        draw(r.data.controller, true);
      });
    }
    function flip(key, question, yes, onText, offText) {
      return function (v, sw) {
        var change = {}; change[key] = v;
        if (!v) return send(change, offText, sw);
        confirmRow(question, yes, 'Leave it off', function () { send(change, onText, sw); }, sw, function () { sw.setAttribute('aria-checked', 'false'); });
      };
    }
    function draw(c, force) {
      if (!c || (!force && asking(card))) return;          // a question is open: it is not wiped
      body.textContent = '';
      body.appendChild(h('div', { class: 'hint', id: 'ctlcodehint', text: 'For when you stand at the node with a MIDI controller and no paired phone. ' +
        'Hold the pad or button that has this action for 3 seconds and let go: the node draws a one-time code on its own display for ' +
        plural(Math.round(c.seconds / 60), 'minute') + ', and one new device pairs with it. Anyone who can reach the controller can do this, so it is off until you switch it on here.' }));
      body.appendChild(toggle('ctlcode-on', 'Guest codes from a controller', c.enabled,
        flip('enabled', 'Let a controller show a guest code? Anyone who can hold a button on a controller plugged into the node can then pair a device as a guest.',
          'Switch it on', 'Codes from a controller are on.', 'Codes from a controller are off.'),
        'Pairs one device as ' + roleName(c.join === 'live' ? 'live' : 'view') + '. It goes by itself after a week unused. The MIDI action is "Show a one-time guest code".'));
      if (c.enabled) {
        // what the join kind pairs (D80): a Guest unless the owner chooses an Operator here; never changed by the box itself
        var pairs = h('select', { class: 'text-input', id: 'ctlcode-join' },
          [['view', 'Guest'], ['live', 'Operator']].map(function (o) { return h('option', { value: o[0], text: o[1], selected: c.join === o[0] }); }));
        pairs.addEventListener('change', function () {
          var to = pairs.value;
          if (to !== 'live') return send({ join: 'view' }, 'A controller\'s join code pairs a guest.');
          confirmRow('Let a controller\'s join code pair an operator? Anyone who can hold a button on a controller plugged into the node can then become an operator and run the room.',
            'Pair operators', 'Keep guests', function () { send({ join: 'live' }, 'A controller\'s join code pairs an operator.'); }, pairs, function () { pairs.value = 'view'; });
        });
        body.appendChild(labelled('A controller\'s join code pairs', pairs, c.join === 'live' ?
          'Anyone at the controller can become an operator now. Phones paired while this said Guest stay guests.' :
          'A guest watches, and plays around while guest controls are open. Choose Operator when staff must be able to get in at the node with no owner there, for example while guest controls are locked.'));
      }
      if (c.enabled) body.appendChild(toggle('ctlcode-owner', 'Owner codes too', c.owner,
        flip('owner', 'Let a controller show an owner code? Anyone who can hold a button on a controller plugged into the node can then pair a device with everything allowed.',
          'Allow owner codes', 'Owner codes from a controller are allowed.', 'Owner codes from a controller are off.'),
        'Pairs one device as ' + roleName('full') + ', like the PIN. Leave it off unless you need it. The MIDI action is "Show a one-time owner code".'));
      if (c.enabled && !c.midi_on) body.appendChild(h('div', { class: 'hint', id: 'ctlcodemidi', text: 'MIDI controllers are switched off (Setup, MIDI controller), so no control can ask for a code yet.' }));
      if (c.enabled) body.appendChild(h('div', { class: 'hint', id: 'ctlcodehow', text: 'Give a pad or button the action under Setup, MIDI controller: tap it on its controller\'s card, or use Learn. ' +
        'On a Launchpad Mini the eighth pad of the top row shows a guest code already. A second press takes the code off the display. At most ' + c.status.per_hour + ' codes an hour.' }));
      var s = c.status;
      if (s.active) {
        body.appendChild(h('div', { class: 'codeshown', id: 'ctlcodeshown', role: 'status' },
          h('span', { text: 'A one-time ' + KIND[s.kind] + ' code is on the node\'s display now, put there from a controller ' + agoWords(s.shown_ago) + '. It works for ' +
            Math.floor(s.seconds_left / 60) + ':' + ('0' + s.seconds_left % 60).slice(-2) + ' more.' }),
          h('div', { class: 'row' }, h('button', { class: 'btn small', id: 'ctlcodeend', text: 'End this code', onclick: function () { send({ cancel: true }, 'The code is ended and off the display.'); } }))));
      } else {
        body.appendChild(h('div', { class: 'hint', id: 'ctlcodelast', text: s.last ?
          'The last one: a ' + KIND[s.last.kind] + ' code, ' + agoWords(s.last.ended_ago) + ', ' + (HOW[s.last.how] || s.last.how) +
          (s.last.device ? ' by the device "' + s.last.device + '" (it is in the list below)' : '') + '.' :
          'No code has been shown from a controller since the node started.' }));
      }
    }
    controllerCodeDraw = function (c) { if (card.isConnected) draw(c); };
    card.appendChild(body);
    return card;
  }
  // People and codes. A presenter gets the first card only, with the guest code only. The owner also gets the paired
  // devices, the links that do not expire and the PIN.
  function accessCards() {
    var full = can('full');
    var first = h('div', { class: 'card', id: 'accesscard' }, h('h2', { text: 'Let someone in' }), letSomeoneIn(full));
    if (!full) return canOp() ? [first, guestDevicesCard(), guestLockCard()] : [first];
    var card = h('div', { class: 'card', id: 'devicescard' }, h('h2', { text: 'Paired devices' }));
    var devices = h('div', { class: 'list sp', id: 'devicelist' });
    var pinOut = h('div', { class: 'msg inmsg', id: 'pinout', role: 'status' });
    // The owner PIN (D77): never on the screen until Show is pressed (a laptop may be on a projector or a stream),
    // gone again by itself and with the page. Each Show, Copy and the Log out question below asks the box for it
    // again; the box counts those and writes a journal line for each, so nothing is kept here.
    var pinField = h('input', { class: 'text-input mono', id: 'pinvalue', readonly: true, 'aria-label': 'Owner PIN', placeholder: '······', value: '' });
    var pinHide = null;
    function hidePin() { clearTimeout(pinHide); pinField.value = ''; }
    function showPin(pin) { pinField.value = pin; pinOut.textContent = ''; clearTimeout(pinHide); pinHide = setTimeout(function () { if (pinField.isConnected) hidePin(); }, PIN_SHOW_MS); }
    var UNKNOWN = 'This panel has not known the PIN since the node started (it keeps only a check value of it). New PIN makes one and shows it here; sudo nxlx-pin on the node prints the current one.';
    // Asks the box for the PIN; `then(pin)` with it, or `unknown()` (by default a note under the field) when this
    // run of the panel does not know it. An error (the rate limit, a stale device) is said in the message line.
    function withPin(then, unknown) {
      api('POST', '/api/pin/show', {}).then(function (r) {
        if (!pinField.isConnected) return;
        if (!r.ok) return say(r.data.error || 'The PIN could not be read.', true);
        if (!r.data.known) { hidePin(); return (unknown || function () { pinOut.textContent = UNKNOWN; })(); }
        then(r.data.pin);
      });
    }
    function copyPin(pin) {
      showPin(pin);              // the plain-http panel has no clipboard API: copy from the field itself
      pinField.focus();
      pinField.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      if (ok) { hidePin(); return say('The PIN is copied.'); }
      (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(pin) : Promise.reject()).then(function () { hidePin(); say('The PIN is copied.'); },
        function () { say('Select the PIN and copy it.'); });
    }
    // Before this device logs out: with another full-access device paired, a plain question; as the last one, the
    // question shows the PIN it will need to pair again (or, when the panel does not know it, offers New PIN first),
    // and reminds that the box draws it on its display while nothing is paired. Never forbidden: sudo nxlx-pin is on
    // the box. The PIN in the question is asked from the box like a Show: counted and in the journal.
    function ownQuestion(then) {
      api('GET', '/api/devices').then(function (r) {
        if (r.ok) S.devices = r.data.devices;          // read again: another owner device may have logged out meanwhile (no redraw: the pressed button stays)
        var others = S.devices.filter(function (x) { return x.role === 'full' && !(S.device && x.id === S.device.id); }).length;
        if (others) return then('Log out on this device? The node forgets it. You will need the PIN to get back in.');
        var last = 'This is the last device with everything allowed. Once it logs out nobody can read the PIN from a panel. ';
        withPin(function (pin) {
          then(last + 'The PIN to pair again is ' + pin + '. The node also draws it on its display while nothing is paired, and sudo nxlx-pin prints it.');
        }, function () {
          then(last + 'This panel does not know the PIN: press Stay and New PIN to get one first, or log out anyway. The node draws the PIN on its display while nothing is paired, and sudo nxlx-pin prints it.');
        });
      });
    }
    // how an owner came in, when it was not the PIN typed by hand (D81): read with the recovery card's notices
    function viaWords(v) { return v === 'recovery' ? ' · came in with a recovery code' : v === 'stick' ? ' · came in with the PIN from a recovery stick' : ''; }
    function drawDevices() {
      devices.textContent = '';
      S.devices.forEach(function (d) {
        var me = !!S.device && d.id === S.device.id;
        devices.appendChild(listRow({ cls: 'device-entry', data: d.id, name: d.name, state: roleName(d.role) + viaWords(d.via) + (me ? ' · this device' : ''),
          primary: me ? h('button', { class: 'btn plain', id: 'logoutbtn', text: 'Log out', 'aria-label': 'Log out this device', onclick: function (e) {
            var control = e.currentTarget;
            ownQuestion(function (question) { if (control.isConnected) logOutHere(control, question); });
          } }) : h('button', { class: 'btn plain', text: 'Remove', 'aria-label': 'Remove ' + d.name, onclick: function (e) {
            confirmRow('Remove ' + d.name + '? It needs a code, a link or the PIN to get back in.', 'Remove', 'Keep it', function () {
              act('POST', '/api/devices/revoke', { id: d.id }, function () {
                S.devices = S.devices.filter(function (x) { return x.id !== d.id; });
                say(d.name + ' is removed.');
                drawDevices();
              });
            }, e.currentTarget);
          } }) }));
      });
    }
    drawDevices();
    var link = h('input', { class: 'text-input mono', readonly: true, 'aria-label': 'Link', hidden: true });
    var linkQr = h('img', { class: 'qr', id: 'linkqr', alt: 'QR code for the link', hidden: true });
    var role = h('select', { class: 'text-input', id: 'linkrole' }, h('option', { value: 'view', text: roleName('view') }), h('option', { value: 'live', text: roleName('live') }));
    card.appendChild(devices);
    card.appendChild(labelled('A link that does not expire', role, 'For someone who is here often. It works until you remove its device from the list above. An operator runs the room day to day: clips, pads, scenes, the schedule, guests. Give that link only to someone you trust with the room.'));
    card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'makelink', text: 'Create link', onclick: function () {
      act('POST', '/api/devices/invite', { name: role.value === 'view' ? 'Guest link' : 'Operator link', role: role.value, origin: location.origin }, function (d) {
        link.value = location.origin + '/#token=' + d.token; link.hidden = false; link.select();
        if (d.qr_svg) { linkQr.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(d.qr_svg); linkQr.hidden = false; }
        api('GET', '/api/devices').then(function (r) { if (r.ok) { S.devices = r.data.devices; drawDevices(); } });
      });
    } })));
    card.appendChild(link);
    card.appendChild(linkQr);
    card.appendChild(h('div', { class: 'field', text: 'The ' + roleName('full') + ' PIN' }));
    card.appendChild(h('div', { class: 'hint', text: 'The PIN pairs a phone with everything allowed. It is on the node\'s display when nothing is paired. Show puts it on this screen for a few seconds: mind a projector or a stream.' }));
    card.appendChild(h('div', { class: 'row' }, pinField));
    card.appendChild(h('div', { class: 'row wrap' },
      h('button', { class: 'btn grow', id: 'showpin', text: 'Show', onclick: function () { withPin(function (pin) { showPin(pin); say('The PIN is on this screen for ' + Math.round(PIN_SHOW_MS / 1000) + ' seconds.'); }); } }),
      h('button', { class: 'btn grow', id: 'copypin', text: 'Copy', onclick: function () { withPin(copyPin); } }),
      h('button', { class: 'btn grow', id: 'newpin', text: 'New PIN', onclick: function (e) {
        confirmRow('Make a new PIN? The old PIN stops working. Phones that are already paired stay paired.', 'New PIN', 'Keep the old one', function () {
          act('POST', '/api/pin/rotate', {}, function (d) { showPin(d.pin); say('The PIN is changed. The new one is on this screen for ' + Math.round(PIN_SHOW_MS / 1000) + ' seconds.'); });
        }, e.currentTarget);
      } })));
    card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'unlockpair', text: 'Unblock joining', onclick: function () {
      act('POST', '/api/pin/unlock', {}, function () { pinOut.textContent = 'Joining is open again (the PIN is unchanged).'; say('Joining is open again.'); });
    } })));
    card.appendChild(h('div', { class: 'hint', text: 'After too many wrong PINs or codes the node stops taking them for a while. Unblock joining opens it again at once.' }));
    card.appendChild(pinOut);
    return [first, controllerCodeCard(), card, guestLockCard(), recoveryCard()];      // the Recovery card: an Owner's only (D81)
  }
  // The lock on guest controls (D80): one state for the box, open unless an Operator or an Owner locks it. On People
  // and codes and on the Room screen.
  function guestLockCard() {
    var locked = guestsLocked();
    var card = h('div', { class: 'card', id: 'guestlockcard' }, h('h2', { text: 'Guest controls' }),
      h('div', { class: 'state', id: 'guestlockline', text: locked ? 'Locked: guests can watch and nothing else.' :
        'Open: guests can apply a scene, play a pad or a clip, choose a shader and switch the projectors.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn big grow' + (locked ? '' : ' on pri'), id: 'guestlock', 'aria-pressed': locked ? 'true' : 'false',
        text: locked ? 'Open guest controls' : 'Lock guest controls for a show', onclick: function () {
          act('POST', '/api/guests', { locked: !locked }, function (d) {
            if (S.status) S.status.guest_controls = d.guest_controls;
            say(d.guest_controls.locked ? 'Guest controls are locked.' : 'Guest controls are open.');
            if (card.parentNode) card.parentNode.replaceChild(guestLockCard(), card);
          });
        } })),
      h('div', { class: 'hint', text: 'One lock for every guest on every phone. It holds until someone opens it again, also after a restart.' }),
      locked && can('full') ? h('div', { class: 'hint', id: 'guestlockjoin', text: 'While this is locked, a code shown from a MIDI controller still pairs a guest, who can only watch. If staff must get in at the node, set "A controller\'s join code pairs" to Operator under Setup > People and codes > A code from a controller.' }) : null);
    return card;
  }
  // An Operator's part of the paired devices (D80): the guests, to remove, and a guest link. The box gives him the
  // guests only and refuses the removal of anyone else.
  function guestDevicesCard() {
    var list = h('div', { class: 'list sp', id: 'guestlist' });
    var link = h('input', { class: 'text-input mono', id: 'guestlinkout', readonly: true, 'aria-label': 'Guest link', hidden: true });
    var card = h('div', { class: 'card', id: 'guestdevices' }, h('h2', { text: 'Guests and operators' }), list);
    function draw() {
      list.textContent = '';
      var guests = S.devices.filter(function (d) { return d.role !== 'full'; });
      if (!guests.length) list.appendChild(h('div', { class: 'hint', id: 'noguests', text: 'No guest is paired.' }));
      guests.forEach(function (d) {
        var me = !!S.device && d.id === S.device.id;         // an operator removes guests and other operators, never himself
        list.appendChild(listRow({ cls: 'device-entry', data: d.id, name: d.name, state: roleName(d.role) + (me ? ' · this device' : ''),
          primary: me ? null : h('button', { class: 'btn plain', text: 'Remove', 'aria-label': 'Remove ' + d.name, onclick: function (e) {
            confirmRow('Remove ' + d.name + '? It needs a code or a link to get back in.', 'Remove', 'Keep it', function () {
              act('POST', '/api/devices/revoke', { id: d.id }, function () {
                S.devices = S.devices.filter(function (x) { return x.id !== d.id; });
                say(d.name + ' is removed.');
                draw();
              });
            }, e.currentTarget);
          } }) }));
      });
    }
    function load() { api('GET', '/api/devices').then(function (r) { if (r.ok && card.isConnected) { S.devices = r.data.devices; draw(); } }); }
    card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'makeguestlink', text: 'Create a guest link', onclick: function () {
      act('POST', '/api/devices/invite', { name: 'Guest link', role: 'view', origin: location.origin }, function (d) {
        link.value = location.origin + '/#token=' + d.token; link.hidden = false; link.select();
        load();
      });
    } })));
    card.appendChild(h('div', { class: 'hint', text: 'A guest link does not expire: it works until you remove its device here. You can remove guests and other operators; an owner\'s device is the owner\'s to remove, and you leave with Log out on About and power.' }));
    card.appendChild(link);
    draw();
    setTimeout(load, 0);
    return card;
  }
  // What a Guest may do while guest controls are open (D80), in one card of its own on Live and on Room. The other
  // controls of those pages stay as they are for a guest (disabled or left out), so nothing a guest can press is
  // refused. Locked: one plain line.
  var guestData = { at: 0, shaders: [] };
  function guestSend(path, body, said, control) {
    return api('POST', path, body).then(function (r) {
      if (r.status === 409 && r.data.confirm && control && control.isConnected) {
        // switching projectors off takes two requests from a guest: the box hands out a token for the second one
        confirmRow('Switch the projectors off? They take a while to come back on.', 'Switch off', 'Leave them on', function () {
          var again = { confirm: r.data.confirm.token };
          Object.keys(body).forEach(function (k) { again[k] = body[k]; });
          guestSend(path, again, said, null);
        }, control);
        return r;
      }
      if (!r.ok) say(r.data.error || 'Something went wrong', true);
      else say(said || '');
      poll();
      return r;
    });
  }
  function guestCard(where) {
    var body = h('div', { class: 'list', id: 'guestbody' });
    var card = h('div', { class: 'card', id: 'guestcard' }, h('h2', { text: 'Guest controls' }), body);
    function btn(id, text, path, send, said) {
      return h('button', { class: 'btn grow', id: id, text: text, onclick: function (e) { guestSend(path, send, said, e.currentTarget); } });
    }
    function draw() {
      body.textContent = '';
      body.appendChild(h('div', { class: 'hint', id: 'guesthint', text: 'You are a guest. Tap a scene, a pad or a clip to start it. Stop and Blackout are at the foot of the screen.' }));
      // (Previous, Next, Stop and Blackout are the strip's, at the foot of every screen: transport())
      // (a clip is played from the Library, a pad from Pads and a scene from Room > Scenes: those screens' own
      // buttons are a guest's while guest controls are open, so this card holds no second copy of them)
      if (moduleOn('shaders')) {
        body.appendChild(h('div', { class: 'k', text: 'Shaders' }));
        // on Pads the big Vibes button above is the guest's own; on Room the ambience card only says what plays
        if (where !== 'pads') body.appendChild(h('div', { class: 'row' }, btn('gvibes', 'Start ambience', '/api/vibes', { on: true }, 'Ambience started'),
          btn('gvibesstop', 'Stop ambience', '/api/vibes', { on: false }, 'Ambience stopped')));
        var shaders = guestData.shaders.filter(function (x) { return !x.refused; });
        var pick = shaders.length ? h('select', { class: 'text-input', id: 'gshader', 'aria-label': 'Shader to show' }, shaders.map(function (x) { return h('option', { value: x.id, text: x.name || x.id }); })) : null;
        body.appendChild(h('div', { class: 'row' }, pick,
          pick ? h('button', { class: 'btn', id: 'gshow', text: 'Show', onclick: function (e) { guestSend('/api/shaders/play', { id: pick.value }, '', e.currentTarget); } }) : null,
          h('button', { class: 'btn' + (pick ? '' : ' grow'), id: 'gvibesnext', text: 'Next', 'aria-label': 'Ambience: the next shader', onclick: function (e) { guestSend('/api/vibes', { next: true }, '', e.currentTarget); } })));
      }
      if (moduleOn('projector')) {
        body.appendChild(h('div', { class: 'k', text: 'Projectors' }));
        body.appendChild(h('div', { class: 'row' }, btn('gprojon', 'Projectors on', '/api/projector', { id: 'all', action: 'on' }, 'Switching the projectors on'),
          btn('gprojoff', 'Projectors off', '/api/projector', { id: 'all', action: 'off' }, 'Switching the projectors off')));
      }
    }
    draw();
    if (Date.now() - guestData.at > 15000) {
      guestData.at = Date.now();
      Promise.all([moduleOn('shaders') ? api('GET', '/api/shaders') : null]).then(function (r) {
        guestData.shaders = r[0] && r[0].ok ? r[0].data.shaders || [] : [];
        if (card.isConnected && !asking(card)) draw();
      });
    }
    return card;
  }
  // One place in the panel (no card is on the page twice, D72): the top of Room > Scenes, where a guest lands; on a
  // box without the Room, the top of Play > Pads.
  function guestNote(where) {
    var d = S.device;
    if (!d || d.role !== 'view' || d.remote) return null;
    if ((where === 'pads') === hasScreen('room/scenes')) return null;
    if (canGuest()) return guestCard(where);
    return guestsLocked() ? h('div', { class: 'card', id: 'guestlocked', role: 'status' }, h('div', { text: LOCKED_TEXT })) : null;
  }
  // Recovery (D81): the ways back in when every owner device is lost. A set of one-time codes for paper, shown once
  // when made (the box keeps only hashes), and the switch for the USB stick at the box. Owners only; the box refuses
  // everyone else and remote support, not only the page.
  function recoveryCard() {
    var card = h('div', { class: 'card', id: 'recoverycard' }, h('h2', { text: 'If every owner device is lost' }));
    var body = h('div', { class: 'list', id: 'recoverybody' });
    function load() { api('GET', '/api/recovery').then(function (r) { if (card.isConnected && r.ok) draw(r.data); }); }
    function when(t) { return t ? new Date(t * 1000).toLocaleString() : '?'; }
    function eventWords(e) {
      if (e.kind === 'code') return 'A recovery code was used by "' + (e.name || 'a device') + '" at ' + when(e.t) + '; ' + plural(e.left, 'code') + ' left.';
      if (e.kind === 'stick-used') return 'The PIN shown for a recovery stick was used by "' + (e.name || 'a device') + '" at ' + when(e.t) + '.';
      return 'The PIN was shown on the node\'s screen at ' + when(e.t) + ' because a recovery stick was put in.';
    }
    function draw(d) {
      if (asking(card)) return;
      body.textContent = '';
      body.appendChild(h('div', { class: 'hint', id: 'recoveryhint', text: 'Two ways in that need no paired phone and no keyboard at the node. ' +
        'Recovery codes: one-time codes you print and keep where you keep the node\'s keys, never with the node; at the pairing screen "I have a recovery code" pairs a phone as ' + roleName('full') + '. ' +
        'A USB stick: a stick with an empty file named nxlx-recover at its top makes the node draw a fresh owner PIN on its own screen for 2 minutes.' }));
      var c = d.codes;
      body.appendChild(h('div', { class: 'field', id: 'recoverystate', text: c ? c.left + ' of ' + c.count + ' codes left · made ' + when(c.made) + ' by ' + (c.by || 'an owner') : 'No recovery codes yet.' }));
      if (c && c.left <= 2) body.appendChild(h('div', { class: 'hint warn', id: 'recoveryfew', text: (c.left ? 'Only ' + plural(c.left, 'code') + ' left.' : 'No codes left.') + ' Make a new set soon and keep the new sheet; the old sheet is then waste paper.' }));
      body.appendChild(h('div', { class: 'row wrap' },
        h('button', { class: 'btn grow', id: 'makerecovery', text: c ? 'Make a new set' : 'Make recovery codes', onclick: function (e) {
          var go = function () { act('POST', '/api/recovery/codes', {}, function (r) { showCodes(r.codes); }); };
          if (!c) return go();
          confirmRow('Make a new set? The ' + plural(c.left, 'code') + ' you kept stop working.', 'Make a new set', 'Keep the old ones', go, e.currentTarget);
        } }),
        c ? h('button', { class: 'btn grow', id: 'cancelrecovery', text: 'Cancel all codes', onclick: function (e) {
          confirmRow('Cancel the ' + plural(c.left, 'code') + '? Nobody can pair with them any more.', 'Cancel them', 'Keep them', function () {
            act('POST', '/api/recovery/cancel', {}, function () { say('The recovery codes are cancelled.'); load(); });
          }, e.currentTarget);
        } }) : null));
      body.appendChild(toggle('recovery-usb', 'A USB stick at the node shows the PIN', d.usb, function (v, sw) {
        api('POST', '/api/recovery/usb', { on: v }).then(function (r) {
          if (!card.isConnected) return;
          if (!r.ok) { say(r.data.error || 'Something went wrong', true); sw.setAttribute('aria-checked', v ? 'false' : 'true'); return; }
          say(v ? 'A recovery stick shows the PIN again.' : 'A recovery stick shows nothing now. The ways in are the codes, sudo nxlx-pin at the node, or a factory reset.');
          load();
        });
      }, 'The screen is the room\'s projector: everyone there sees the PIN for 2 minutes. It is a new PIN each time, it works once, and it dies when the stick comes out. Switch this off where strangers can reach the node.'));
      var st = d.stick;
      if (st && st.active) body.appendChild(h('div', { class: 'codeshown', id: 'stickshown', role: 'status', text: 'The PIN is on the node\'s screen now for a recovery stick, ' + st.seconds_left + ' s more. Take the stick out to end it.' }));
      var log = (d.log || []).slice().reverse().slice(0, 5);
      if (log.length) body.appendChild(h('div', { class: 'list', id: 'recoverylog' }, log.map(function (e) { return h('div', { class: 'hint warn', text: eventWords(e) }); })));
    }
    // The codes, once. Print uses the browser's print dialog, which a phone may not have: Copy puts them on the
    // clipboard (or selects them to copy by hand on plain http), and the hint says to keep the paper, not the phone.
    function showCodes(codes) {
      body.textContent = '';
      // They stay only while this screen is looked at: hidden for more than a moment (another app, the phone locked)
      // or ten minutes on, they go and the card is back to its count (review of #122, L4).
      var hiddenTimer = null, tenMinutes = null;
      function away() { clearTimeout(hiddenTimer); clearTimeout(tenMinutes); document.removeEventListener('visibilitychange', onVis); }
      function gone() { away(); if (card.isConnected) load(); }
      function onVis() { if (document.visibilityState === 'hidden') hiddenTimer = setTimeout(gone, 1500); else clearTimeout(hiddenTimer); }
      document.addEventListener('visibilitychange', onVis);
      tenMinutes = setTimeout(gone, 600000);
      body.appendChild(h('div', { class: 'hint warn', text: 'These codes are on this screen now and never again, not while this screen is shared or projected. Print them or write them down, then keep the paper where you keep the node\'s keys. Each works once and pairs a phone as ' + roleName('full') + '. They leave this screen by themselves when you switch away or after ten minutes.' }));
      var list = h('ol', { class: 'codes', id: 'recoverycodes' }, codes.map(function (c) { return h('li', { class: 'mono', text: c }); }));
      body.appendChild(list);
      var area = h('textarea', { class: 'text-input mono', id: 'recoverytext', readonly: true, rows: 8, 'aria-label': 'The recovery codes, to copy', hidden: true });
      area.value = codes.join('\n');
      body.appendChild(area);
      body.appendChild(h('div', { class: 'row wrap' },
        h('button', { class: 'btn grow', id: 'printrecovery', text: 'Print', onclick: function () { printCodes(codes); } }),
        h('button', { class: 'btn grow', id: 'copyrecovery', text: 'Copy', onclick: function () { copyCodes(area, codes); } }),
        h('button', { class: 'btn grow', id: 'recoverydone', text: 'Done, I kept them', onclick: gone })));
    }
    function copyCodes(area, codes) {
      area.hidden = false;
      area.focus();
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      if (ok) { area.hidden = true; return say('The codes are copied. Paste them somewhere safe, then clear the clipboard.'); }
      (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(codes.join('\n')) : Promise.reject()).then(function () { area.hidden = true; say('The codes are copied.'); },
        function () { say('Select the codes and copy them.'); });
    }
    function printCodes(codes) {
      if (typeof window.print !== 'function') return say('This browser cannot print. Use Copy, or write the codes down.', true);
      printPage(h('div', { id: 'printsheet' },
        h('h1', { text: 'nxlx.mastercontrol recovery codes' }),
        h('p', { text: 'Node: ' + location.host + ', made ' + new Date().toLocaleString() + '. Each code works once and pairs a phone with everything allowed. Keep this sheet where you keep the keys, never with the node.' }),
        h('ol', { class: 'codes' }, codes.map(function (c) { return h('li', { text: c }); })),
        h('p', { text: 'To use one: open the panel, tap "I have a recovery code" and type it. Cross it off. Then make a new set under Setup, People and codes.' })));
    }
    card.appendChild(body);
    load();
    return card;
  }
  // A page to print and pin up in a studio: the panel address as a QR code (no access in it), plus the current guest
  // and presenter codes if any. Printed from the browser; nothing leaves the box.
  function printSheet(d) {
    var sheet = h('div', { id: 'printsheet' },
      h('h1', { text: 'nxlx.mastercontrol' }),
      h('p', { text: 'Scan with your phone camera to open the control panel. You need a code from the person running the show, or the PIN on the node.' }),
      h('div', { class: 'sheet-row' },
        h('figure', {}, h('img', { class: 'qr-big', alt: 'QR code for the control panel', src: '/api/qr.svg?for=panel' }), h('figcaption', { text: location.origin + '/' }))),
      d.codes.length ? h('div', { class: 'sheet-row' }, d.codes.map(function (c) {
        return h('figure', {}, h('img', { class: 'qr-big', alt: 'QR code for the ' + roleName(c.role) + ' code', src: '/api/qr.svg?for=' + c.role + '&t=' + Date.now() }),
          h('figcaption', { text: roleName(c.role) + ': ' + c.code + ' (expires)' }));
      })) : null,
      h('p', { class: 'k', text: 'Codes shown here expire. The panel address above does not.' }));
    printPage(sheet);
  }
  // A sheet (#printsheet) printed by itself: on the page only while the print dialog is up, gone again after it,
  // and only once its images have loaded. Shared by the access sheet and the recovery codes.
  function printPage(sheet) {
    document.body.appendChild(sheet);
    document.body.classList.add('printing');
    var done = function () { document.body.classList.remove('printing'); if (sheet.parentNode) sheet.parentNode.removeChild(sheet); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    var imgs = sheet.querySelectorAll('img'), left = imgs.length;
    var go = function () { window.print(); setTimeout(done, 1000); };
    if (!left) return go();
    Array.prototype.forEach.call(imgs, function (im) { var fin = function () { if (--left === 0) go(); }; im.addEventListener('load', fin); im.addEventListener('error', fin); });
  }

  // ---- shell ----------------------------------------------------------
  // The Room screen lives in room.js; it borrows these helpers.
  // letIn: the guest code part of People and codes, so staff on the Room screen need not leave it to let a guest in.
  function roomCtx() {
    return { h: h, api: api, say: say, can: ctxCan, owner: function () { return can('full'); }, guestOpen: canGuest, guestSend: guestSend, guestLock: canOp() ? guestLockCard : null,
      screen: screenKey, moduleOn: moduleOn, state: S, letIn: function () { return letSomeoneIn(false); },
      confirmRow: confirmRow, switchFeature: shaderCtx().switchFeature, poll: poll,
      openShaders: function () { openSys('vibes', S.tab === 'system' ? null : S.tab); },
      openProjectors: can('full') ? function () { openSys('projectors', S.tab === 'system' ? null : S.tab); } : null };
  }
  function stopTimers() {
    [netTimer, midiTimer, midiLightTimer, accessTimer, updateTimer, healthTimer, indexTimer, syncTimer, confirmTimer, pageStateTimer, dmxTimer, oscTimer, nowTimer].forEach(clearTimeout);
  }
  // ---- Now (the owner, 2026-11-06: "a control centre that VJs can use"; built 2026-11-07) ----------------------
  // What is on and what needs you, first. One screen of its own area: Needs you across the top, then On the screens,
  // The room, The node and Today, which stand as four columns on a laptop, two on a tablet and one on a phone (the
  // stylesheet). Each row says where it is looked after and its button opens that place. Every card is read from
  // what the node answers to the pages that own it (health, sources, room, each Setup row's own state), every 5 s
  // for the live parts and every 30 s for the rows of Setup; nothing is drawn under a finger (held), and an answer to
  // a Now that was left is dropped (its own element, not an id).
  var nowTimer = null, nowRowsAt = 0, NOW_SURF = {};      // NOW_SURF: the surfaces each source is on, in words
  var NOW_TODAY = ['access', 'schedule', 'updates'];
  var NOW_NODE = ['soundin', 'network', 'support'];       // rows of Setup that are the node's own, under The node
  var CLOCK_FROM = { tap: 'tapped', sound: 'from the sound', link: 'from Ableton Link', osc: 'from OSC' };
  function nowRow(id, name, state, open) {
    var chip = h('span', { class: 'chip' }), text = h('span', { class: 'navstate' });
    showState(chip, text, state);
    return h('div', { class: 'item nowrow', id: id },
      h('div', { class: 'nowwords' }, h('div', { class: 'lname', text: name }), text),
      h('div', { class: 'row' }, chip, open ? h('button', { class: 'btn small', text: open[0], 'aria-label': open[0] + ': ' + name, onclick: open[1] }) : null));
  }
  function nowOpen(id) {            // a page of Setup, or the screen that is its home
    if (HOMES[id] && hasScreen(HOMES[id])) return function () { go(HOMES[id]); };
    return function () { openSys(id, 'now'); };
  }
  var HEALTH_STATE = { ok: 'ready', warn: 'check', bad: 'problem', unknown: null };
  // a wall's state (mctl/room.py) as a chip: on, off, on its way, some on and some off, a projector that does not answer
  var WALL_STATE = { on: 'active', off: 'off', 'warming up': 'setup', 'cooling down': 'setup', mixed: 'check', 'no answer': 'problem', checking: null, empty: null };
  var TRANSITION_WORDS = { cut: 'Cut', dip: 'Dip to black', crossfade: 'Crossfade', 'wipe-from-left': 'Wipe from left', 'wipe-from-right': 'Wipe from right',
    'wipe-from-top': 'Wipe from top', 'wipe-from-bottom': 'Wipe from bottom', 'slide-left': 'Slide off left', 'slide-right': 'Slide off right', 'slide-up': 'Slide off up', 'slide-down': 'Slide off down' };
  function nowPart() {
    clearTimeout(nowTimer);
    var live = can('live'), full = can('full');
    // switching projectors is for an owner or an operator in the room: the node refuses it to a support login below full
    var hands = canOp() && !(S.device && S.device.remote);
    var needsList = h('div', { class: 'list', id: 'nowneedslist' }, h('div', { class: 'hint', text: 'Checking...' }));
    var needs = h('div', { class: 'card nowneeds', id: 'nowneeds' }, h('h2', { id: 'nowneedshead', text: 'Needs you' }), needsList);
    var srcList = h('div', { class: 'list', id: 'nowsources' },
      nowRow('nowsrc-1', 'Source 1', { chip: null, text: '' }, null));
    var cue = function (id, text, fn) { return h('button', { class: 'btn small grow', id: id, text: text, disabled: !live, onclick: fn }); };
    var screens = h('div', { class: 'card', id: 'nowscreens' }, h('h2', { text: 'On the screens' }), srcList,
      h('div', { class: 'row nowcues' },
        (function () {               // one fade button, out then in, decided by the node (D75): worded by fadeShow, as the strip's
          var b = h('button', { class: 'btn small grow', 'data-cls': 'btn small grow', id: 'nowfade', text: 'Fade out', disabled: !live, onclick: function () { act('POST', '/api/fade', { seconds: 2 }, poll); } });
          fadeShow(b, (S.status || {}).mix);
          return b;
        })(),
        cue('nownext', 'Next clip', function () { act('POST', '/api/control', { action: 'next' }, poll); }),
        cue('nowstop', 'Stop', function () { act('POST', '/api/control', { action: 'stop' }, poll); }),
        testPattern()),
      h('div', { class: 'row' }, h('button', { class: 'btn small', id: 'nowtopads', text: 'Open the pads', onclick: function () { go('play/pads'); } })));
    var hasRoom = !!window.mctlRoom && moduleOn('room');
    var scenesRow = h('div', { class: 'room-scenes nowscenes', id: 'nowscenes' });      // (the Room's own blocks: a long name stays inside them)
    var wallsList = h('div', { class: 'list', id: 'nowwalls' });
    var room = h('div', { class: 'card', id: 'nowroom' }, h('h2', { text: 'The room' }),
      hasRoom ? scenesRow : null, wallsList,
      h('div', { class: 'row' },
        h('button', { class: 'btn small grow', id: 'nowallon', text: 'All on', disabled: !hands || !hasRoom, onclick: function () {
          act('POST', '/api/room/group', { group: 'all', action: 'on' }, function () { say('Everything: on, started'); refresh(); });
        } }),
        h('button', { class: 'btn small grow', id: 'nowalloff', text: 'All off', disabled: !hands || !hasRoom, onclick: function (e) {
          confirmRow('Switch every projector off?', 'All off', 'Not now', function () {
            act('POST', '/api/room/group', { group: 'all', action: 'off' }, function () { say('Everything: off, started'); refresh(); });
          }, e.currentTarget);
        } }),
        hasRoom ? h('button', { class: 'btn small', id: 'nowtowalls', text: 'Open the walls', onclick: function () { go('room/walls'); } }) : null));
    var nodeList = h('div', { class: 'list', id: 'nownode' });
    // the node's clock (D116) and Ableton Link (D117), with Tap: a line of its own, drawn when its answer comes
    // (read by an owner or an operator; Tap only in the room: the node refuses it to a support login, D116)
    var clockRow = canOp() ? nowRow('nownode-clock', 'Clock', { chip: null, text: 'Checking...' }, canOp() && !(S.device && S.device.remote) ? ['Tap', function () {
      act('POST', '/api/tempo/tap', {}, function (d) {
        var bpm = d && d.clock && d.clock.bpm;
        say(bpm ? 'Tapped: ' + bpm + ' BPM' : 'Tapped. Tap again in time.');
        askClock();
      });
    }] : null) : null;
    var node = h('div', { class: 'card', id: 'nownodecard' }, h('h2', { text: 'The node' }), clockRow ? h('div', { class: 'list', id: 'nowclock' }, clockRow) : null, nodeList);
    var todayList = h('div', { class: 'list', id: 'nowtoday' });
    // who is here and what they last changed (D126): drawn from the status the panel asks for every second
    var presence = h('div', { class: 'list', id: 'nowpresence' });
    var today = h('div', { class: 'card', id: 'nowtodaycard' }, h('h2', { text: 'Today' }), presence, todayList);
    var root = h('div', { class: 'screen nowscreen', id: 'nowscreen' }, needs, h('div', { class: 'nowgrid' }, screens, room, node, today));
    var last = { health: null, sources: null, room: null, output: null, events: null, mapper: null };

    function rows() {               // the rows of Setup that Now reads, each from its own page's answer
      return sysRows().filter(function (r) { return rowShown(r) && rowFetchable(r); });
    }
    function askRows() {
      nowRowsAt = Date.now();
      var asked = {};
      return Promise.all(rows().map(function (row) {
        return (asked[row.url] = asked[row.url] || api('GET', row.url)).then(function (r) { keepAnswer(row, r); });
      }).concat(full ? [api('GET', '/api/output').then(function (r) { last.output = r.ok ? r.data : null; }),
                        api('GET', '/api/events').then(function (r) { if (r.ok) last.events = r.data.events; })] : []));      // (a failed look keeps the last rows)
    }
    function draw() {
      var hd = last.health;
      // Needs you: each problem by itself, with the button that fixes it where the panel can (the owner's direction:
      // "each problem with its fix button"). The node's own lines and each projector come from Health, so neither
      // the Health row nor the Projectors row is said again; every other row of Setup that says Problem or Check
      // stands as itself, with Open to its page.
      var needRows = [], troubled = function (x) { return !!x && (x.state === 'bad' || x.state === 'warn'); };
      var need = function (id, name, x, fix) { needRows.push({ id: id, name: name, s: { chip: HEALTH_STATE[x.state] || null, text: x.text }, fix: fix }); };
      if (hd) {
        [['power', 'Power'], ['temperature', 'Temperature'], ['player', 'Player']].forEach(function (k) {
          if (!troubled(hd[k[0]])) return;
          need('node-' + k[0], k[1], hd[k[0]], k[0] === 'player' && full && hd.player.state === 'bad' ? ['Restart player', function (e) {
            confirmRow('Restart the player? The picture stops for a few seconds.', 'Restart player', 'Not now', function () {
              act('POST', '/api/player/restart', {}, function () { say('The player is restarting. It is back in a few seconds.'); refresh(); });
            }, e.currentTarget);
          }] : ['Open', nowOpen('health')]);
        });
        (hd.helpers || []).forEach(function (x) {
          if (!x.running && x.name !== 'nxlx-netd') need('helper-' + x.name, x.label, { state: 'bad', text: 'Not running' }, ['Open', nowOpen('health')]);
        });
        (hd.projectors || []).forEach(function (x) {
          if (!troubled(x)) return;
          need('proj-' + x.id, x.name, x, live ? ['Try again', function () {        // asks the projector how it is, now
            act('POST', '/api/projector', { id: x.id, action: 'state' }, function () { say(x.name + ': asked again.'); refresh(); });
          }] : null);
        });
        // a disk running low or full (mctl/health.py): clips are removed in the Library (Delete is the owner's), so the
        // media disk's line opens it for an owner; any other disk, or for an operator, opens Health
        (hd.storage || []).forEach(function (x) {
          if (!troubled(x)) return;
          var media = (x.folders || []).indexOf('media') >= 0 && full && hasScreen('play/library');
          need('storage-' + String(x.id).replace(/\W/g, '-'), 'Storage', storageLine(x), media ? ['Open the library', function () { go('play/library'); }] : ['Open', nowOpen('health')]);
        });
        if (hd.osc_open && full) need('osc', 'OSC', hd.osc_open, ['Open', nowOpen('osc')]);
      }
      sysRows().filter(rowShown).forEach(function (r) {
        if (r.id === 'health' || r.id === 'projectors') return;
        if (r.id === 'osc' && hd && hd.osc_open && full) return;      // (said above, from Health: one line, not two)
        var s = sysState(r);
        if (s.chip === 'problem' || s.chip === 'check') needRows.push({ id: r.id, name: r.name, s: s, fix: ['Open', nowOpen(r.id)] });
      });
      needRows.sort(function (a, b) { return (a.s.chip === 'problem' ? 0 : 1) - (b.s.chip === 'problem' ? 0 : 1); });
      // (a question open on a line, Restart player's, is not wiped by the next look: the list waits for its answer)
      if (!asking(needsList)) keepCursor(needsList, function () {
        needsList.textContent = '';
        needRows.forEach(function (x) { needsList.appendChild(nowRow('nowneed-' + x.id, x.name, x.s, x.fix)); });
        if (!needRows.length) needsList.appendChild(h('div', { class: 'state', id: 'nownothing', text: 'Nothing needs you.' }));
      });
      document.getElementById('nowneedshead') && (document.getElementById('nowneedshead').textContent = needRows.length ? 'Needs you (' + needRows.length + ')' : 'Needs you');
      // On the screens: each source and what it plays (Source 1 follows the strip, every second), and the surfaces
      // it is on where the mapping is on (D101: a surface shows Source 1 unless it names another)
      var sd = last.sources, md = last.mapper;
      NOW_SURF = {};
      if (md && md.enabled && md.on && (md.surfaces || []).length) {
        // the node's own rule (D101, mapper.py shown_source): a surface draws its own source only when the player
        // has that many sources (the mapper's `sources`), and Source 1 otherwise
        var has = Math.max(1, md.sources || 1);
        var shown = function (s) { return s.source > 1 && s.source <= has ? s.source : 1; };
        for (var k = 1; k <= Math.max(has, (sd && sd.count) || 1); k++) {
          var on = md.surfaces.filter(function (s) { return s.on !== false && shown(s) === k; }).map(function (s) { return s.name; });
          NOW_SURF[k] = on.length ? 'on ' + on.join(', ') : 'on no surface';
        }
      }
      keepCursor(srcList, function () {
        Array.prototype.slice.call(srcList.querySelectorAll('.nowrow:not(#nowsrc-1)')).forEach(function (el) { el.remove(); });
        (sd && sd.count >= 2 ? sd.sources : []).filter(function (x) { return x.source > 1; }).forEach(function (x) {
          var words = (x.idle ? 'Nothing loaded' : x.name || 'Playing') + (NOW_SURF[x.source] ? ' \u00b7 ' + NOW_SURF[x.source] : '');
          srcList.appendChild(nowRow('nowsrc-' + x.source, 'Source ' + x.source, { chip: x.idle ? 'off' : 'active', text: words }, null));
        });
      });
      // The room: the scenes, and one line for each projector
      var rd = last.room;
      if (hasRoom) keepCursor(scenesRow, function () {
        scenesRow.textContent = '';
        ((rd && rd.scenes) || []).forEach(function (s) {
          var on = !!rd.job && rd.job.scene === s.id;
          scenesRow.appendChild(h('button', { class: 'btn big room-scene nowscene' + (on ? ' on' : ''), id: 'nowscene-' + s.id, text: s.name, 'aria-pressed': on ? 'true' : 'false', disabled: !live, onclick: function () {
            act('POST', '/api/room/scene', { scene: s.id }, function () { say(s.name + ': started'); refresh(); });
          } }));
        });
        if (!rd || !(rd.scenes || []).length) scenesRow.appendChild(h('div', { class: 'hint', text: full ? 'No scenes yet: they are made under Room.' : 'No scenes yet.' }));
      });
      keepCursor(wallsList, function () {
        wallsList.textContent = '';
        // the walls (the Room's groups), each with its state in a line and On and Off, as the Room's Walls screen
        // has them; a node with no walls (or no Room module) lists its projectors instead
        var walls = hasRoom && rd && rd.groups ? rd.groups.filter(function (g) { return g.projectors.length; }) : [];
        if (walls.length) {
          walls.forEach(function (g) {
            var row = nowRow('nowwall-' + g.id, g.name, { chip: WALL_STATE[g.state] === undefined ? null : WALL_STATE[g.state], text: g.text }, null);
            if (hands) {
              // On and Off as the Walls screen sends them; Off asks first (a projector needs a minute to cool), and the
              // pair waits while one is on its way
              var pair = [];
              var send = function (w) {
                pair.forEach(function (b) { b.disabled = true; });
                act('POST', '/api/room/group', { group: g.id, action: w.toLowerCase() }, function () { say(g.name + ': ' + w + ', started'); refresh(); })
                  .then(function () { pair.forEach(function (b) { b.disabled = false; }); });
              };
              ['On', 'Off'].forEach(function (w) {
                var b = h('button', { class: 'btn small', text: w, 'data-action': w.toLowerCase(), 'aria-label': g.name + ': ' + w, onclick: function (e) {
                  if (w === 'On') return send(w);
                  confirmRow('Switch ' + g.name + ' off? Its projectors need about a minute to cool before they can come on again.', 'Off', 'Not now', function () { send(w); }, e.currentTarget);
                } });
                pair.push(b);
                row.querySelector('.row').appendChild(b);
              });
            }
            wallsList.appendChild(row);
          });
          return;
        }
        ((hd && hd.projectors) || []).forEach(function (x) {
          wallsList.appendChild(nowRow('nowproj-' + x.id, x.name, { chip: HEALTH_STATE[x.state] || null, text: x.text }, canOp() ? ['Open', nowOpen('projectors')] : null));
        });
        if (!hd || !(hd.projectors || []).length) wallsList.appendChild(h('div', { class: 'hint', id: 'nownoprojectors', text: 'No projectors on the list.' }));
      });
      // The node: power, temperature, the player and the load, from Health
      keepCursor(nodeList, function () {
        nodeList.textContent = '';
        if (!hd) { nodeList.appendChild(h('div', { class: 'hint', text: 'Checking...' })); return; }
        [['power', 'Power'], ['temperature', 'Temperature'], ['player', 'Player']].forEach(function (k) {
          var x = hd[k[0]]; if (x) nodeList.appendChild(nowRow('nownode-' + k[0], k[1], { chip: HEALTH_STATE[x.state] || null, text: x.text }, null));
        });
        var busy = hd.cpu_percent !== null && hd.cpu_percent >= 90;
        nodeList.appendChild(nowRow('nownode-load', 'Load', { chip: busy ? 'check' : 'ready', text: hd.cpu_percent === null ? '?' : hd.cpu_percent + '% of all cores' }, null));
        if (hd.addresses && hd.addresses.length) nodeList.appendChild(nowRow('nownode-address', 'Address', { chip: null, text: hd.addresses[0] }, null));
        // the output the picture goes to (D128), the Owner's: chosen on Screen output
        var od = last.output;
        if (full && od) nodeList.appendChild(nowRow('nownode-output', 'Output', { chip: null, text: (od.using ? outputLabel(od, od.using) : 'No output') +
          (od.saved === 'auto' ? ', automatic' : '') + (od.av && od.av.restart_needed ? ' \u00b7 the AV output needs a restart' : '') }, ['Open', nowOpen('screen')]));
        // sound in, the network and remote support, each as its row of Setup says it
        NOW_NODE.forEach(function (id) {
          var r = sysRows().filter(function (x) { return x.id === id; })[0];
          if (r && rowShown(r)) nodeList.appendChild(nowRow('nownode-' + id, r.name, sysState(r), ['Open', nowOpen(id)]));
        });
        nodeList.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn small', id: 'nowtohealth', text: 'Open Health', onclick: nowOpen('health') })));
      });
      // Today: who is connected, the schedule, remote support, updates (each row of Setup as the index says it)
      keepCursor(todayList, function () {
        todayList.textContent = '';
        NOW_TODAY.forEach(function (id) {
          var r = sysRows().filter(function (x) { return x.id === id; })[0];
          if (r && rowShown(r)) todayList.appendChild(nowRow('nowtoday-' + id, r.name, sysState(r), ['Open', nowOpen(id)]));
        });
        // what happened: the node's last five events (D125), the whole log on Health
        if (!full) return;
        var ev = h('div', { class: 'list', id: 'nowevents' }, h('div', { class: 'k', text: 'What happened' }));
        (last.events || []).slice(0, 5).forEach(function (e, i) { ev.appendChild(eventRow(e, 'nowevent-' + i)); });
        if (last.events && !last.events.length) ev.appendChild(h('div', { class: 'state', text: 'Nothing yet.' }));
        ev.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn small', id: 'nowtoevents', text: 'The whole log', onclick: nowOpen('health') })));
        todayList.appendChild(ev);
      });
    }
    // the clock: its tempo, who set it, and Link's peers (GET /api/tempo), drawn into its own line
    function askClock() {
      if (!clockRow) return;
      api('GET', '/api/tempo').then(function (r) {
        if (!root.isConnected || pressing()) return;
        if (!r.ok) { showState(clockRow.querySelector('.chip'), clockRow.querySelector('.navstate'), { chip: null, text: 'Not answering' }); return; }
        var c = r.data.clock || {}, l = r.data.link || {};
        var words = c.state === 'running' ? c.bpm + ' BPM' + (c.source ? ', ' + (CLOCK_FROM[c.source] || c.source) : '') : 'No tempo yet: tap it, or let the sound or Link set it';
        if (l.on) words += l.peers ? ' \u00b7 following Ableton Link, ' + plural(l.peers, 'peer') : ' \u00b7 Ableton Link on, no peers yet';
        showState(clockRow.querySelector('.chip'), clockRow.querySelector('.navstate'), { chip: c.state === 'running' ? 'active' : 'off', text: words });
      });
    }
    function look() {
      clearTimeout(nowTimer);
      if (document.visibilityState !== 'hidden') askClock();
      // a hidden tab asks nothing (as poll() does): it looks again in 5 s, and asks once it is shown
      if (document.visibilityState === 'hidden') { nowTimer = setTimeout(refresh, 5000); return; }
      // the rows of Setup every 30 s, on their own: a slow one does not hold up the 5 s looks
      if (Date.now() - nowRowsAt > 30000) askRows().then(function () { if (root.isConnected && !held('now', refresh)) draw(); });
      Promise.all([
        api('GET', '/api/health'), api('GET', '/api/sources'), hasRoom ? api('GET', '/api/room') : Promise.resolve(null),
        moduleOn('mapper') && can('view') ? api('GET', '/api/mapper') : Promise.resolve(null)
      ]).then(function (rs) {
        if (!root.isConnected) return;
        nowTimer = setTimeout(refresh, 5000);
        if (held('now', refresh)) return;
        last.health = rs[0] && rs[0].ok ? rs[0].data : last.health;
        if (rs[0] && rs[0].ok) keepAnswer({ id: 'health' }, rs[0]);
        last.sources = rs[1] && rs[1].ok ? rs[1].data : null;
        last.room = rs[2] && rs[2].ok ? rs[2].data : last.room;
        last.mapper = rs[3] && rs[3].ok ? rs[3].data : null;      // a failed answer says nothing old about the surfaces
        draw();
      });
    }
    function refresh() { if (root.isConnected) look(); }
    nowRowsAt = 0;
    look();
    return root;
  }
  // Who is connected now and the last changes (D126), as the node tells this device (it leaves out what this role
  // may not know: an Operator is told the Owner's device by its role, a support login no names). Calm: two lines and
  // up to three changes, under Today, kept up to date by the status the panel already asks for every second.
  function presenceAgo(s) { if (typeof s !== 'number' || !(s >= 0)) return ''; return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; }      // (its own name: agoWords is the OSC page's)
  function nowPresence(p) {
    var box = document.getElementById('nowpresence');
    if (!box) return;
    if (!p) { box.textContent = ''; box.dataset.words = ''; return; }      // no presence in the answer: nothing old is left
    var devices = Array.isArray(p.devices) ? p.devices : [], changes = Array.isArray(p.changes) ? p.changes : [];
    var who = devices.map(function (d) { return (d.name || d.role) + (d.you ? ' (you)' : ''); });
    // the guests the node counts and does not list to this device (the Owner's list has them by name already)
    var guests = Math.max(0, (p.guests || 0) - devices.filter(function (d) { return d.role === 'Guest'; }).length);
    if (guests) who.push(plural(guests, 'guest'));
    var lines = [nowRow('nowhere', 'Connected now', { chip: null, text: (p.count || 0) + ' here' + (who.length ? ': ' + who.join(', ') : '') }, null)];
    changes.slice(0, 3).forEach(function (c, i) {
      var by = c.you ? 'you' : c.by ? c.by + (c.role ? ' (' + c.role + ')' : '') : c.role || 'someone';
      var when = presenceAgo(c.seconds_ago);
      lines.push(nowRow('nowchange-' + i, c.area, { chip: null, text: 'Changed by ' + by + (when ? ', ' + when : '') }, null));
    });
    var words = lines.map(function (l) { return l.textContent; }).join('|');
    if (box.dataset.words === words) return;                  // the same as a second ago: nothing is drawn again
    box.dataset.words = words;
    box.textContent = '';
    lines.forEach(function (l) { box.appendChild(l); });
  }
  // Source 1's line on Now: what the strip says plays, the place in the clip and the transition (patchLive, every second)
  function nowLive(what, pl, mix) {
    var row = document.getElementById('nowsrc-1');
    if (!row) return;
    var np = document.getElementById('np');
    var name = what || (np ? np.textContent : '');
    var place = pl.duration > 0 ? clock(pl.position) + ' / ' + clock(pl.duration) : '';
    var how = mix.transition ? (TRANSITION_WORDS[mix.transition] || mix.transition) + (mix.duration ? ', ' + mix.duration + ' s' : '') : '';
    showState(row.querySelector('.chip'), row.querySelector('.navstate'), { chip: pl.running && pl.path ? 'active' : 'off', text: [name, place, how, NOW_SURF[1]].filter(Boolean).join(' · ') });
    fadeShow(document.getElementById('nowfade'), mix);
  }
  // ---- the Workspace shell (D65, D72) ----------------------------------
  // Four areas: Play (Pads, Library, Shaders), Shape (Effect, Picture, Sound, and Mapping), Room (Scenes, Walls,
  // Guests) and Setup (an index, and one page at a time). Under 600 px the areas are tabs at the foot, with the open
  // area's screens in a row under the title. From 600 px a rail at the left has one button per area and nothing
  // else, and the open area's screens are tabs across the top of the workspace. Where there is room (the
  // stylesheet says from where) an area is a desk: its screens stand side by side as columns, all equally live,
  // and only a tool that needs the whole width (Mapping) is a tab beside the desk; Setup keeps its index in view
  // as a column beside the open page. The transport strip is at the foot of every screen.
  // An area is ONE build with a column per screen, at every width: which columns are shown is the stylesheet's
  // affair, so a tab or a change of the window's width draws nothing again, and no card is ever on the page twice.
  // Every card is the one the panel had before, built by the function that built it.
  var AREAS = [['now', 'Now'], ['play', 'Play'], ['shape', 'Shape'], ['room', 'Room'], ['setup', 'Setup']];
  // what the title bar says where an area's screens share the page
  var AREA_JOBS = { play: 'Start a pad, a clip or a shader.', shape: 'Put an effect on, set the picture and the sound.', room: 'Run the room: scenes, walls and guests.' };
  // pages of the old System that are a screen of another area now (the Setup index still lists them, and opens them there)
  var HOMES = { vibes: 'play/shaders', mapping: 'shape/mapping', sound: 'shape/sound', graphics: 'play/graphics' };
  var BACK_NAMES = { now: 'Now', play: 'Play', shape: 'Shape', room: 'Room', index: 'Setup' };
  function hasScreen(key) { return screenList().some(function (x) { return x.key === key; }); }
  function screenKey() {            // the open screen, from what is built: 'area/screen'
    if (S.tab !== 'system') return S.tab + '/' + S.part[S.tab];
    if (!S.sys) return 'setup/index';
    return HOMES[S.sys] && hasScreen(HOMES[S.sys]) ? HOMES[S.sys] : 'setup/' + S.sys;      // (a page whose module is off is a page of Setup, with its switch)
  }
  // The screens this device has now, in the order of the tabs. A screen whose module is switched off is not among
  // them (the owner switches it on from its row of the Setup index), nor is one that would be empty for this role.
  // tab: the build it is in; part: its column of that build (a screen with none is drawn by itself: Mapping, and
  // every page of Setup).
  function screenList() {
    var rows = sysRows(), remote = !!(S.device && S.device.remote);
    function row(id) { return rows.filter(function (r) { return r.id === id; })[0]; }
    function has(id) { var r = row(id); return !!r && (!r.module || moduleOn(r.module)) && (rowShown(r) || !!r.plain); }
    function scr(area, id, name, job, tab, more) {
      var o = { key: area + '/' + id, area: area, id: id, name: name, job: job, tab: tab, sys: null, part: null };
      Object.keys(more || {}).forEach(function (k) { o[k] = more[k]; });
      return o;
    }
    var list = [];
    // Now (2026-11-07): what is on and what needs you, for whoever runs the night (an owner, an operator)
    if (canOp()) list.push(scr('now', 'now', 'Now', 'What is on, and what needs you.', 'now', { part: 'now' }));
    list.push(
      scr('play', 'pads', 'Pads', 'Start what sits on a pad.', 'play', { part: 'pads' }),
      scr('play', 'library', 'Library', 'Play clips, pictures and live inputs.', 'play', { part: 'library' }));
    if (has('vibes')) list.push(scr('play', 'shaders', 'Shaders', 'Pick a shader, or let Vibes play a set.', 'play', { part: 'shaders' }));
    if (has('graphics')) list.push(scr('play', 'graphics', 'Graphics', 'Put text and logos on the screen.', 'system', { sys: 'graphics' }));
    if (window.mctlEffects && moduleOn('shaders')) list.push(scr('shape', 'effect', 'Effect', 'Put an effect over the picture.', 'shape', { part: 'effect' }));
    list.push(scr('shape', 'picture', 'Picture', 'Set how the picture looks and where it sits.', 'shape', { part: 'picture' }));
    if (has('sound')) list.push(scr('shape', 'sound', 'Sound', 'How loud, and where it comes out.', 'shape', { part: 'sound' }));
    if (has('mapping')) list.push(scr('shape', 'mapping', 'Mapping', 'Fit the picture to the wall.', 'system', { sys: 'mapping' }));
    if (window.mctlRoom && moduleOn('room')) {
      list.push(scr('room', 'scenes', 'Scenes', 'Set the whole room with one tap.', 'room', { part: 'scenes' }));
      list.push(scr('room', 'walls', 'Walls', 'One wall at a time: power, source and mutes.', 'room', { part: 'walls' }));
      if (can('live') && !remote) list.push(scr('room', 'guests', 'Guests', 'Let someone in, and end their code.', 'room', { part: 'guests' }));
    }
    list.push(scr('setup', 'index', 'Setup', 'Find a setting. Each row opens one page.', 'system'));
    rows.forEach(function (r) {
      if (HOMES[r.id] || !rowShown(r) || (r.module && !moduleOn(r.module))) return;
      list.push(scr('setup', r.id, r.name, '', 'system', { sys: r.id }));
    });
    return list;
  }
  function menuKey() { return screenList().map(function (x) { return x.key; }).join(' '); }
  function wsScrollTop() { window.scrollTo(0, 0); }
  // What S says is made to fit what this device has: a page that is a column of an area's build is that column, and
  // a column this device does not have (its module went off, the role has no such screen) is the area's first.
  function settle() {
    var list = screenList();
    if (S.tab === 'room' && !list.some(function (x) { return x.tab === 'room'; })) S.tab = 'play';
    if (S.tab === 'now' && !list.some(function (x) { return x.tab === 'now'; })) S.tab = 'play';
    if (S.tab === 'system') {
      var home = S.sys && HOMES[S.sys] && list.filter(function (x) { return x.key === HOMES[S.sys]; })[0];
      if (!home || !home.part) return;
      S.tab = home.tab; S.part[home.tab] = home.part; S.sys = null;
    }
    var mine = list.filter(function (x) { return x.tab === S.tab && x.part; });
    if (mine.some(function (x) { return x.part === S.part[S.tab]; })) return;
    // The open column is gone. If it was a page whose module has just been switched off (Shaders and Vibes), the
    // owner stays with that page: it is a page of Setup now, with its switch and nothing else.
    var key = S.tab + '/' + S.part[S.tab], id = Object.keys(HOMES).filter(function (k) { return HOMES[k] === key; })[0];
    var row = id && sysRows().filter(function (r) { return r.id === id; })[0];
    S.part[S.tab] = mine[0].part;
    if (row && rowShown(row)) { S.tab = 'system'; S.sys = id; S.sysFrom = 'index'; }
  }
  // ---- an area's one build ----
  var PARTS = {
    now: { now: function () { return nowPart(); } },
    play: { pads: live, library: media, shaders: function () { return pagePart('vibes'); } },
    shape: { effect: effectPart, picture: picturePart, sound: function () { return pagePart('sound'); } }
  };
  // One column: a named region with its screen in it. Its heading is shown where the columns stand side by side,
  // the same small one for every column; a column that is a page (Shaders, Sound) shows its own title and sentence
  // only where it stands alone, and keeps its switch beside the column's heading.
  function column(x, screen) {
    var col = h('section', { class: 'deskcol' + (x.part === S.part[x.tab] ? ' cur' : ''), 'data-col': x.part, role: 'region', 'aria-label': x.name, tabindex: -1 },
      h('h2', { class: 'deskhead', text: x.name }), screen);
    col.drawnFrom = stamp(x.part);
    return col;
  }
  // What a column that does not follow the box by itself was drawn from (the others ask the box themselves).
  function stamp(part) {
    var st = S.status || {}, pl = st.player || {}, m = st.mix || {};
    if (part === 'pads') return JSON.stringify([S.banks, m.transition, m.duration]);
    if (part === 'library') return JSON.stringify([S.media, S.mediaInfo]);
    if (part === 'picture') return JSON.stringify(m);
    if (part === 'sound') return JSON.stringify([pl.volume, pl.muted]);
    return '';
  }
  // Somebody is at work in this part of the page: a name is being typed, a list is open, a question waits for its
  // answer, a file is on its way up.
  function inUse(el) {
    var a = document.activeElement;
    var field = a && el.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' ||
      (a.tagName === 'INPUT' && !/^(range|checkbox|radio|button|submit|reset|color|file)$/.test(a.type)));
    return !!field || asking(el) || (!!S.uploading && !!el.querySelector('#uploads'));
  }
  // A tab of the build that is on the page was pressed. Nothing is drawn again for that, but the box's lists are
  // read again, as a tap on a tab always read them, and a column whose own list or setting has changed meanwhile
  // (from another phone, a controller, the schedule) is drawn again by itself, unless somebody is at work in it.
  // The workspace says it is busy while the box is asked (aria-busy).
  var freshening = 0;
  function freshen() {
    var main = document.getElementById('wsmain'), n = ++freshening;
    if (main) main.setAttribute('aria-busy', 'true');
    return loadAll().then(function () {
      if (n !== freshening) return;
      var now = document.getElementById('wsmain');
      if (now) now.removeAttribute('aria-busy');
      if (!S.device || !now || menuKey() !== S.menu) return render();
      Array.prototype.forEach.call(now.querySelectorAll(':scope > .desk > .deskcol[data-col]'), function (col) {
        var part = col.getAttribute('data-col');
        if (PARTS[S.tab] && PARTS[S.tab][part] && stamp(part) !== col.drawnFrom && !inUse(col)) redrawPart(part);
      });
    });
  }
  function areaDesk() {
    var mine = screenList().filter(function (x) { return x.tab === S.tab && x.part; });
    if (S.tab === 'room') return roomDesk(mine);
    return h('div', { class: 'desk', id: 'wsdesk', 'data-area': S.tab, 'data-cols': mine.length }, mine.map(function (x) { return column(x, PARTS[S.tab][x.part]()); }));
  }
  // One column of the area that is built is drawn again, and the others stay as they are: a bank of pads, a flip
  // of the picture or the list of clips must not wipe a name that is being typed in the column beside it. Where
  // that column is not on the page, everything is drawn.
  // For a redraw a moment after a press: if the person has gone to another page in that moment, the column is not on
  // the page and nothing is drawn. (redrawPart would draw everything then, and wipe the page that was just opened.)
  function redrawPartIfShown(part) {
    if (S.device && app.querySelector('main.ws > .desk > .deskcol[data-col="' + part + '"]')) redrawPart(part);
  }
  function redrawPart(part) {
    var col = S.device && PARTS[S.tab] && PARTS[S.tab][part] && app.querySelector('main.ws > .desk > .deskcol[data-col="' + part + '"]');
    if (!col) return render();
    keepCursor(col, function () { col.replaceChild(PARTS[S.tab][part](), col.lastChild); });
    col.drawnFrom = stamp(part);
    patchLive();
  }
  // The open column of the build that is on the page: marked, and the menus with it; nothing is drawn again.
  function showPart(part) {
    var desk = app.querySelector('main.ws > .desk');
    S.part[S.tab] = part;
    S.last[S.tab] = S.tab + '/' + part;
    Array.prototype.forEach.call(desk.children, function (el) { if (el.hasAttribute('data-col')) el.classList.toggle('cur', el.getAttribute('data-col') === part); });
    redrawChrome();
    // a column that asks the box by itself (the Shaders page) waits while it is hidden, and is told when it is shown again
    try { window.dispatchEvent(new CustomEvent('mctlshown', { detail: part })); } catch (e) { /* an old browser: the column's own timer looks within seconds */ }
  }
  function colShown(el) { return !!el && el.getClientRects().length > 0; }
  // Open a screen by its key. Another column of the build that is on the page is shown without drawing anything
  // again (where the columns stand side by side it is brought into view and given the cursor's place); anything
  // else reads the box's state and draws, as a tap on a tab always did.
  function go(key) {
    S.landing = false;              // a screen chosen by hand is never taken back by the start screen (Now)
    key = OLD_TABS[key] || key;
    var list = screenList(), sc = list.filter(function (x) { return x.key === key; })[0];
    if (!sc && key === 'shape/effect') sc = list.filter(function (x) { return x.key === 'shape/picture'; })[0];      // (no effects on this box: the area's next screen)
    if (!sc) return;
    S.last[sc.area] = sc.key;
    var desk = app.querySelector('main.ws > .desk'), col = sc.part && sc.tab === S.tab && desk && desk.querySelector(':scope > .deskcol[data-col="' + sc.part + '"]');
    if (col) {
      S.msg = ''; say('');
      var beside = Array.prototype.filter.call(desk.children, colShown).length > 1;
      showPart(sc.part);
      if (!beside) wsScrollTop();
      else {
        col.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (!document.activeElement || document.activeElement === document.body) col.focus({ preventScroll: true });
      }
      return freshen();
    }
    // a page of Setup is one to come back from (the phone's back gesture returns to the index)
    if (sc.sys && !HOMES[sc.sys]) { if (history.state && history.state.sys) history.replaceState({ sys: sc.sys }, ''); else history.pushState({ sys: sc.sys }, ''); }
    else if (history.state && history.state.sys) history.replaceState(null, '');
    if (sc.part) S.part[sc.tab] = sc.part;
    S.tab = sc.tab; S.msg = ''; S.sys = sc.sys; S.sysFresh = false; S.sysFrom = null;
    return loadAll().then(render).then(wsScrollTop);
  }
  function goArea(area) {           // the area's button: back to the screen it was left on (Setup: always its index)
    var list = screenList().filter(function (x) { return x.area === area; });
    var last = area !== 'setup' && area !== screenKey().split('/')[0] && list.filter(function (x) { return x.key === S.last[area]; })[0];
    if (list.length) go((last || list[0]).key);
  }
  // The title bar, the tabs of the area's screens, the rail (from 600 px) and the area tabs (a phone). All four are
  // in the page at every width; the stylesheet shows the ones for the panel's width (container "app").
  // paged: the screen is a page of its own with its heading and sentence, so the bar's title is not a second heading.
  function chrome(paged) {
    var list = screenList(), key = screenKey(), area = key.split('/')[0];
    var cur = list.filter(function (x) { return x.key === key; })[0];
    var areas = AREAS.filter(function (a) { return list.some(function (x) { return x.area === a[0]; }); });
    var areaName = AREAS.filter(function (a) { return a[0] === area; })[0][1];
    var mine = list.filter(function (x) { return x.area === area; });
    var desk = mine.filter(function (x) { return x.part; });      // the screens that share the page where there is room
    if (desk.length < 2) desk = [];
    // (a page with its own heading and sentence has its name on the line, so the bar is the same on every screen)
    // (a page of Setup whose module is off is not among the screens: its row gives the name)
    var pageRow = !cur && paged && S.sys ? sysRows().filter(function (r) { return r.id === S.sys; })[0] : null;
    var job = !cur ? (pageRow ? pageRow.name : '') : paged ? cur.name : cur.job ? (mine.length > 1 && area !== 'setup' ? cur.name + ': ' : '') + cur.job : '';
    var item = function (x, cls, text) {
      return h('button', { class: cls + (x.key === key ? ' on' : ''), id: 'sub-' + x.key.replace('/', '-'), 'data-go': x.key, 'aria-current': x.key === key ? 'page' : false, text: text || x.name,
        onclick: function () { go(x.key); } });
    };
    // (two lines for what the screen is for: the open screen's own, and the area's for where its screens share the
    // page, which the stylesheet shows in its place: no column of a desk is "the current one")
    var head = h('header', { class: 'wshead', id: 'wshead' },
      h('div', { class: 'wsheadmain' },
        h(paged ? 'div' : 'h1', { class: 'wstitle', id: 'wstitle', text: areaName }),
        h('p', { class: 'wsjob' + (cur && cur.part && desk.length ? ' one' : ''), id: 'wsjob', text: job, title: job || false, hidden: !job }),
        cur && cur.part && desk.length ? h('p', { class: 'wsjob all', id: 'wsjoball', text: AREA_JOBS[area] }) : null),
      h('span', { class: 'wsbrand', text: 'nxlx.mastercontrol' }),
      h('div', { class: 'pill k', id: 'pill', role: 'button', tabindex: '0', 'aria-haspopup': 'dialog', title: 'This node: status, this device, nodes and tools',
        onclick: function (e) { nodeSheetShow(true, e.currentTarget); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nodeSheetShow(true, e.currentTarget); } } }),
      nodesShown() ? h('button', { class: 'btn small nodesbtn', id: 'nodesbtn', text: 'Nodes', 'aria-haspopup': 'dialog', 'aria-expanded': S.nodeSheet ? 'true' : 'false', onclick: nodesToggle }) : null);
    // The tabs. Where the area is a desk, its columns are one tab ("Effect · Picture · Sound") beside the tools
    // that need the whole width; an area whose screens all share the page has no tabs there at all. Play's Shaders
    // column is the exception (D72, changed 2026-10-10): up to 1699 px the desk is Pads and Library and Shaders is a
    // tab beside it with the whole width (its own laptop form needs 900 px); from 1700 px the three share the page.
    // Both are built; the stylesheet shows the one for the width (.m: a column's tab, gone from 1200 px; .m3: gone
    // from 1700 px; .p3 on the bar: Play with the three).
    var mid = area === 'play' ? desk.filter(function (x) { return x.part !== 'shaders'; }) : desk;
    var onDesk = !!(cur && cur.part && mid.indexOf(cur) >= 0);
    var joined = mid.length && mid.length < mine.length ? h('button', { class: 'btn segbtn dj' + (onDesk ? ' on' : ''), id: 'sub-' + area + '-desk', 'data-desk': area,
      'aria-current': onDesk ? 'page' : false, text: mid.map(function (x) { return x.name; }).join(' · '),
      onclick: function () { var last = mid.filter(function (x) { return x.key === S.last[area]; })[0]; go((last || mid[0]).key); } }) : null;
    var sub = area !== 'setup' && mine.length > 1 ? h('nav', { class: 'wssub' + (desk.length === mine.length ? ' all' : '') + (mid.length < desk.length ? ' p3' : ''), id: 'wssub', 'aria-label': 'Screens of ' + areaName },
      h('div', { class: 'seg' }, joined, mine.map(function (x) { return item(x, 'btn segbtn' + (x.part && desk.length ? (mid.indexOf(x) >= 0 ? ' m' : ' m3') : '')); }))) : h('div', { class: 'wssub', id: 'wssub', hidden: true });
    var area1 = function (a, cls, prefix) {
      return h('button', { class: cls + (a[0] === area ? ' on' : ''), id: prefix + a[0], 'data-ar': a[0], text: a[1], 'aria-current': a[0] === area ? 'page' : false,
        onclick: function () { goArea(a[0]); } });
    };
    var side = h('nav', { class: 'wsside', id: 'wsside', 'aria-label': 'Areas' }, areas.map(function (a) { return area1(a, 'wsar', 'side-'); }));
    var tabs = h('nav', { class: 'tabs wstabs', id: 'wstabs', 'aria-label': 'Areas' }, areas.map(function (a) { return area1(a, 'btn', 'tab-'); }));
    return { head: head, sub: sub, side: side, tabs: tabs, key: key };
  }
  // ---- the node switcher (fleet step 2b, D127; the device plan was approved on 2026-11-07) ----------------
  // Nodes on this network, from GET /api/nodes, under the title bar. It is asked only when Nodes is pressed or Look
  // again: never before, and never on a timer. (The Owner's Setup page of it asks once when it is opened, to say
  // whether looking is on: opening it is the press. The Setup index and Now never ask.) A node opens in a new tab over its own secure connection, with a
  // plain link: nothing of this node (its token, its PIN, the page's address) goes with it, and the other node asks
  // for its own pairing. The exception (D132): a node this node trusts opens signed in, by a one-time ticket in a form
  // (nodeHandOver), never the token or the PIN. What the list says is what other devices on the network say, so names are text only, a
  // row is keyed by the node's id with its address beside the name, one id or one name at two addresses is a
  // conflict with no Open, and a node without a secure connection has no Open either. This device remembers by id
  // where it opened a node before, and says when that node's address changed. The browser checks the certificate
  // against the root installed on this device; the panel cannot, so it says to stop at a certificate warning.
  // Operator and Owner, not over remote support (the node refuses it there: network things stay in the room).
  var NODES_KEY = 'mctl.nodes.opened';
  // The key before the rename (D138): copied once to the new one and removed, so the nodes this device opened stay
  // listed. Remove in the release after the cutover.
  var OLD_NODES_KEY = 'pvj.nodes.opened';
  try {
    var oldNodes = localStorage.getItem(OLD_NODES_KEY);
    if (oldNodes !== null) {
      if (localStorage.getItem(NODES_KEY) === null) localStorage.setItem(NODES_KEY, oldNodes);
      localStorage.removeItem(OLD_NODES_KEY);
    }
  } catch (e) { /* storage blocked: nothing to carry over */ }
  function nodesShown() { return canOp() && !(S.device && S.device.remote); }
  var NODES_KEPT = 32;               // nodes this device remembers opening, the latest first
  // What other devices say is checked here as well as on the node: an id is 32 hex digits, a port a whole number from
  // 1 to 65535, and an address four numbers in a private range (10/8, 172.16/12, 192.168/16), the only addresses a
  // node on the venue's network has. Anything else is shown as text and never becomes part of a link.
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
  function nodesMemory() {           // {id: {address, port}}, only well-formed entries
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
  function nodesRemember(n) {       // (only a row that has Open, so never a conflict or a bad address)
    if (!nodeId(n.id) || !nodeHost(n) || !nodePort(n.port)) return;
    try {
      var m = nodesMemory(), keep = {};
      keep[n.id] = { address: n.address, port: n.port };
      Object.keys(m).filter(function (id) { return id !== n.id; }).slice(0, NODES_KEPT - 1).forEach(function (id) { keep[id] = m[id]; });
      localStorage.setItem(NODES_KEY, JSON.stringify(keep));
    } catch (e) { /* private window: nothing kept */ }
  }
  var NODES_WARN = 'If your device warns about a certificate, stop there: it is not one of your nodes, or it has changed.';
  var NODES_NOTE = 'A node opens in a new tab over its secure connection. One this node trusts opens signed in, without its PIN; the others ask for their own PIN. ' + NODES_WARN;
  var NODES_NOT_BUILT = 'this node does not hand devices to other nodes';
  var IOS_STANDALONE = navigator.standalone === true;
  // Opening a trusted node signed in (D132, design section 5): a tab named for the node is opened inside the press (no
  // pop-up blocker objects) with no opener; this node is asked for a one-time ticket, bound to a secret only this page
  // keeps (the node holds its hash); the ticket and the secret go to the other node in a form posted to that tab, never
  // in an address. Any refusal sends the tab to the node's own address instead, where it asks for its PIN, and says why
  // here. A node that appeared after the panel was loaded is not in the page's policy, so the browser stops the form:
  // the line then says to reload the panel.
  var handing = null;
  document.addEventListener('securitypolicyviolation', function (e) {
    if (!handing || e.effectiveDirective !== 'form-action') return;
    var x = handing; handing = null;
    try { x.w.close(); } catch (err) { /* already gone */ }
    sayAt(x.line, 'This panel was opened before ' + x.name + ' joined. Reload the panel, then press Open again.', true);
  });
  function hex(bytes) { return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''); }
  function nodeHandOver(n, name, url, fromId, line) {
    var target = 'nxlx-' + n.id, w = null;
    try { w = window.open('', target); } catch (e) { w = null; }
    if (!w) { sayAt(line, 'The browser did not open a new tab. Allow pop-ups for this panel, then press Open again.', true); return; }
    try { w.opener = null; } catch (e) { /* the browser did it */ }
    try { w.document.title = name; w.document.body.textContent = 'Signing in to ' + name + '...'; } catch (e) { /* not ours to write */ }
    sayAt(line, 'Signing in to ' + name + '...');
    function pin(why) {
      sayAt(line, 'Not signed in to ' + name + ', so it asks for its PIN: ' + why + '.', true);
      try { w.location.replace(url); } catch (e) { /* the tab was closed */ }
    }
    var secret;
    try {
      var b = new Uint8Array(16); crypto.getRandomValues(b); secret = hex(b);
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
      var f = h('form', { method: 'POST', action: a, target: target, enctype: 'application/x-www-form-urlencoded', hidden: true },
        h('input', { type: 'hidden', name: 'ticket', value: String(r.data.ticket || '') }),
        h('input', { type: 'hidden', name: 'secret', value: secret }),
        h('input', { type: 'hidden', name: 'from', value: fromId }));
      handing = { w: w, line: line, name: name };
      setTimeout(function () { if (handing && handing.w === w) handing = null; }, 3000);
      document.body.appendChild(f);
      f.submit();
      f.parentNode.removeChild(f);
      sayAt(line, name + ' is opening in its own tab.');
    }, function () { pin('this browser cannot make the one-time secret'); });
  }
  function nodeWhere(n) { return String(n.address) + (nodePort(n.port) && n.port !== 443 && n.port !== 80 ? ':' + n.port : ''); }
  var NODE_TIERS = { lean: 'Pi 3 class', standard: 'Pi 4', full: 'Pi 5 or computer' };
  // Looking for nodes, on or off (the Owner's; POST /api/nodes/discovery). Off also stops the announcement, so it is
  // asked first.
  function nodesDiscovery(on, control, after) {
    if (on) return act('POST', '/api/nodes/discovery', { on: true }, after);
    confirmRow('Stop looking? This node also stops telling other nodes it is here.', 'Stop', 'Keep looking', function () {
      act('POST', '/api/nodes/discovery', { on: false }, after);
    }, control);
  }
  var NODES_STATE = { on: 'On: this node tells other nodes it is here, and looks for them.', off: 'Off: this node neither tells other nodes it is here nor looks for them.',
    'no-avahi': 'On, but this node cannot tell others it is here: its announcing service (avahi) is not installed. It still looks for other nodes.',
    'avahi-stopped': 'On, but this node cannot tell others it is here: its announcing service (avahi) is stopped. It still looks for other nodes.' };
  // The Setup page: the switch, what it does now, and the way to the list. The list is asked once, when the page opens.
  function nodesSetupCard() {
    var state = h('div', { class: 'hint', id: 'nodessetstate', role: 'status', text: 'Looking...' });
    var row = h('div', { class: 'row', id: 'nodessetrow' });
    var card = h('div', { class: 'card', id: 'nodessetcard' }, h('h2', { text: 'Looking for other nodes' }), state, row,
      h('div', { class: 'hint', id: 'nodessetnote', text: 'Nodes on one network find each other by multicast DNS, the way node-01.local works. Only the name, kind, version and an id go out; no settings and no clip names. A venue network that blocks multicast, or Wi-Fi with client isolation, shows no nodes. The choice is this node\'s own: a settings import does not carry it.' }));
    function draw(r) {
      row.textContent = '';
      if (!r.ok) { state.textContent = 'This node could not say. Open the page again.'; return; }
      var dv = (r.data || {}).discovery || {};
      state.textContent = (NODES_STATE[dv.state] || (dv.on ? 'On.' : 'Off.')) + (dv.detail && !NODES_STATE[dv.state] ? ' ' + dv.detail : '');
      row.appendChild(h('button', { class: 'btn' + (dv.on ? '' : ' on pri') + ' grow', id: 'nodessetswitch', text: dv.on ? 'Stop looking for nodes' : 'Look for nodes', onclick: function (e) {
        nodesDiscovery(!dv.on, e.currentTarget, look);
      } }));
      if (dv.on && document.getElementById('nodesbtn')) row.appendChild(h('button', { class: 'btn grow', id: 'nodessetlist', text: 'Show the nodes', onclick: function () {
        if (!document.getElementById('nodespop')) nodesToggle();
      } }));
    }
    function look() { api('GET', '/api/nodes').then(function (r) { if (card.isConnected) draw(r); }); }
    setTimeout(look, 0);       // (asked once the card is on the page)
    return card;
  }
  // Nodes that open each other (D132, design sections 7 and 9): the Owner's, over https (GET /api/fleet). The switch
  // "Accept devices from other nodes" (off signs out every device that came from another node), the nodes this node
  // trusts (on the signed fleet list, or accepted by fingerprint), Remove a node from this cluster, the removals with
  // Allow again (the fingerprint typed back) and, after a node removed others, the banner and Allow again everything it
  // removed. A node without hand-overs (404) shows no card.
  // (a list row: what THAT node gives to devices from this one; an acceptance: what THIS node gives to devices from it)
  // (said as what happens to a person who comes over: the owner, 2026-11-11, of the first words, "What does this section
  // mean? I don't understand")
  var CARRY_THERE = { full: 'Someone from this node who opens it keeps their role there.', live: 'Someone from this node who opens it can run the show there, not change settings.', none: 'Someone from this node needs its PIN.' };
  var CARRY_HERE = { full: 'Someone from it who opens this node keeps their role here.', live: 'Someone from it who opens this node can run the show here, not change settings.', none: 'Someone from it needs this node\'s PIN.' };
  function clusterCard() {
    var body = h('div', { id: 'clusterbody' }, h('div', { class: 'hint', text: 'Looking...' }));
    var line = h('div', { class: 'msg inmsg', id: 'clustermsg', role: 'status' });
    var card = h('div', { class: 'card', id: 'clustercard' }, h('h2', { text: 'Nodes that open each other' }), line, body);
    // The nodes on the network are asked for when the card opens and after a change of trust only (asking may start a
    // scan, D127), not after every press on the card (review of PR 278)
    var seenNodes = [];
    function look(nodesToo) {
      api('GET', '/api/fleet').then(function (r) {
        if (!r.ok || !nodesToo) return r;
        return api('GET', '/api/nodes').then(function (n) { seenNodes = n.ok && Array.isArray(n.data.nodes) ? n.data.nodes : []; return r; });
      }).then(function (r) { if (card.isConnected) draw(r); });
    }
    function warn(id, text) { return h('div', { class: 'confirm', id: id, role: 'alert', text: text }); }
    function draw(r) {
      body.textContent = '';
      if (r.status === 404) { card.hidden = true; return; }
      if (!r.ok) { body.appendChild(h('div', { class: 'hint', id: 'clusternone', text: sentence(r.data.error || 'this node could not say') + '.' })); return; }
      var d = r.data || {}, me = (d.self && d.self.id) || null;
      (Array.isArray(d.banner) ? d.banner : []).forEach(function (b, i) {
        body.appendChild(h('div', { class: 'confirm' + (b.red ? ' bad' : ''), id: 'clusterbanner-' + i, role: 'alert',
          text: String(b.text || '') + '. If that was not you, remove that node below, then allow again what it removed.' }));      // (it starts with a node's name: no capital added)
      });
      if (d.removed_from_cluster) body.appendChild(warn('clusterout', 'Another node removed this node from the cluster. It works on its own, and other nodes ask for its PIN.'));
      if (d.deny_problem) body.appendChild(warn('clusterdeny', 'The list of removed nodes has a problem: ' + String(d.deny_problem) + '.'));
      if (d.list_problem) body.appendChild(warn('clusterlist', sentence(String(d.list_problem)) + '.'));
      var sw = h('div', { class: 'row', id: 'clusteracceptrow' });
      body.appendChild(h('div', { class: 'hint', id: 'clusteraccepttext', text: d.accept
        ? 'Accepting devices from other nodes: a device signed in on a node trusted here opens this node without its PIN.'
        : 'Not accepting devices from other nodes: every device pairs here with this node\'s own PIN.' }));
      body.appendChild(sw);
      sw.appendChild(h('button', { class: 'btn grow' + (d.accept ? '' : ' on pri'), id: 'clusteraccept', text: d.accept ? 'Stop accepting devices from other nodes' : 'Accept devices from other nodes',
        onclick: function (e) {
          var post = function () { act('POST', '/api/fleet/accept', { on: !d.accept }, function () { sayAt(line, d.accept ? 'This node no longer accepts devices from other nodes.' : 'This node accepts devices from the nodes it trusts.'); look(); }); };
          if (!d.accept) return post();
          confirmRow('Stop? Every device that came here from another node is signed out now.', 'Stop accepting', 'Keep', post, e.currentTarget);
        } }));
      if (d.self && d.self.fingerprint) body.appendChild(h('p', { class: 'hint', id: 'clusterprint' }, 'This node\'s fingerprint, for another node\'s Owner to check: ',
        h('span', { class: 'mono', text: String(d.self.fingerprint) })));
      body.appendChild(h('h3', { class: 'k', text: 'Fleet list' }));
      var held = d.list;
      body.appendChild(h('p', { class: 'hint', id: 'clusterlistheld', text: held
        ? 'Holding "' + String(held.name || 'the fleet list') + '", serial ' + held.serial + (held.issued ? ', signed ' + held.issued : '') + ', naming ' + (held.nodes || []).length + ' nodes.'
        : 'No fleet list is loaded. A fleet list is signed on your own computer with your root (tools/boxcert.py fleet sign); load its two files here.' }));
      var listPick = h('input', { type: 'file', id: 'clusterlistpick', multiple: true, accept: '.json,.sig', hidden: true, 'aria-label': 'Choose fleet.json and fleet.sig' });
      listPick.addEventListener('change', function () {
        var files = Array.prototype.slice.call(listPick.files || []);
        listPick.value = '';
        var json = files.filter(function (f) { return /\.json$/i.test(f.name); }), sig = files.filter(function (f) { return /\.sig$/i.test(f.name); });
        if (json.length !== 1 || sig.length !== 1) { sayAt(line, 'Choose the two files together: fleet.json and fleet.sig.', true); return; }
        if (json[0].size > 65536 || sig[0].size > 8192) { sayAt(line, 'Those files are larger than a fleet list can be.', true); return; }
        Promise.all([json[0].text(), sig[0].text()]).then(function (t) {
          act('POST', '/api/fleet/list', { list: t[0], sig: t[1] }, function (res) {
            var l = res && res.list;
            sayAt(line, l ? 'The fleet list "' + String(l.name || '') + '", serial ' + l.serial + ', is loaded.' : 'The fleet list is loaded.');
            look();
          });
        }, function () { sayAt(line, 'Those files could not be read. Choose them again.', true); });
      });
      body.appendChild(listPick);
      body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn grow', id: 'clusterlistload', text: held ? 'Load a newer fleet list' : 'Load a fleet list', onclick: function () { listPick.click(); } })));
      var trusted = [], seen = Object.create(null);
      ((d.list && d.list.nodes) || []).forEach(function (n) { if (n.id !== me && !seen[n.id]) { seen[n.id] = 1; trusted.push({ id: n.id, name: n.name, how: 'On the fleet list' + (d.list.name ? ' "' + d.list.name + '"' : '') + '. ' + (CARRY_THERE[n.carry] || '') }); } });
      var acceptedIds = Object.create(null);
      (d.accepted || []).forEach(function (n) { acceptedIds[n.id] = 1; if (!seen[n.id]) { seen[n.id] = 1; trusted.push({ id: n.id, name: n.name, how: 'Accepted here by its fingerprint. ' + (CARRY_HERE[n.carry] || '') }); } });
      body.appendChild(h('h3', { class: 'k', text: 'Trusted nodes' }));
      var list = h('div', { class: 'list', id: 'clustertrusted' });
      body.appendChild(list);
      if (!trusted.length) list.appendChild(h('div', { class: 'state', id: 'clusternotrust', text: 'No node is trusted yet. A node is trusted when it is on a fleet list you signed, or when this node\'s Owner accepted it by its fingerprint.' }));
      trusted.forEach(function (n) {
        var name = String(n.name || 'a node');
        list.appendChild(h('div', { class: 'item nowrow clusteritem', id: 'clusternode-' + String(n.id).replace(/\W/g, '') },
          h('div', { class: 'nowwords' }, h('div', { class: 'lname', text: name }), h('span', { class: 'navstate', text: n.how })),
          h('div', { class: 'row' }, acceptedIds[n.id] ? h('button', { class: 'btn small', text: 'Stop trusting here', 'aria-label': 'Stop trusting ' + name + ' here', onclick: function (e) {
            confirmRow('Stop trusting ' + name + ' on this node? Devices that came here from it are signed out here. Other nodes are not told.', 'Stop trusting', 'Keep', function () {
              act('POST', '/api/fleet/accepted/remove', { id: n.id }, function () { sayAt(line, name + ' is no longer trusted here.'); look(true); });
            }, e.currentTarget);
          } }) : null, h('button', { class: 'btn small', text: 'Remove from this cluster', 'aria-label': 'Remove ' + name + ' from this cluster', onclick: function (e) {
            confirmRow(name + ' will be refused by every node in this cluster, and every device it carried will be signed out everywhere.', 'Remove', 'Keep', function () {
              act('POST', '/api/fleet/remove', { id: n.id }, function (res) {
                var k = res && typeof res.signed_out === 'number' ? res.signed_out : 0;
                sayAt(line, name + ' was removed from this cluster. ' + (k === 1 ? '1 device it carried was' : k + ' devices it carried were') + ' signed out here.');
                look(true);
              });
            }, e.currentTarget);
          } }))));
      });
      var others = seenNodes.filter(function (n) { return nodeId(n.id) && n.id !== me && !seen[n.id] && n.https === true; })
        .filter(function (n, i, all) { return all.findIndex(function (m) { return m.id === n.id; }) === i; });
      body.appendChild(h('h3', { class: 'k', text: 'Trust a node by its fingerprint' }));
      var cand = h('div', { class: 'list', id: 'clustercandidates' });
      body.appendChild(cand);
      if (!others.length) cand.appendChild(h('div', { class: 'state', id: 'clusternocand', text: 'No other node on this network is waiting to be trusted. Nodes show here when looking for nodes is on and they answer over a secure connection.' }));
      others.forEach(function (n) {
        var name = String(n.name || 'a node'), slot = h('div', { class: 'row' });
        var rowId = 'clustercand-' + n.id;
        slot.appendChild(h('button', { class: 'btn small', text: 'Trust by fingerprint', 'aria-label': 'Trust ' + name + ' by its fingerprint', onclick: function () {
          slot.textContent = '';
          slot.appendChild(h('span', { class: 'hint', text: 'Asking ' + name + ' for its fingerprint...' }));
          api('POST', '/api/fleet/accepted/look', { id: n.id }).then(function (res) {
            slot.textContent = '';
            if (!res.ok) { sayAt(line, String(res.data.error || 'That node did not answer'), true); look(); return; }
            var carry = null;
            var typed = h('input', { type: 'text', class: 'grow mono', id: 'clustercandtyped-' + n.id, autocomplete: 'off', spellcheck: 'false',
              'aria-label': name + '\'s fingerprint, read on its own panel', placeholder: 'Its fingerprint, read on its own panel' });
            var trust = h('button', { class: 'btn small', id: 'clustercandtrust-' + n.id, text: 'Trust ' + name, disabled: true });
            var choices = h('div', { class: 'row nscarry', role: 'group', 'aria-label': 'When someone from ' + name + ' opens this node' });
            [['full', 'They keep their role (an Owner there is an Owner here)'], ['live', 'They can run the show but not change settings (Operator at most)'], ['none', 'They need this node\'s PIN']].forEach(function (c) {
              choices.appendChild(h('button', { class: 'btn small', 'aria-pressed': 'false', 'data-carry': c[0], text: c[1], onclick: function (e) {
                carry = c[0];
                Array.prototype.forEach.call(choices.children, function (b) { b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false'); b.classList.toggle('on', b === e.currentTarget); });
                trust.disabled = !carry || !typed.value.trim();
              } }));
            });
            typed.addEventListener('input', function () { trust.disabled = !carry || !typed.value.trim(); });
            trust.addEventListener('click', function () {
              act('POST', '/api/fleet/accepted', { id: n.id, carry: carry, typed: typed.value }, function () { sayAt(line, name + ' is trusted here now.'); look(true); });
            });
            slot.appendChild(h('div', { class: 'list sp', id: 'clustercandask-' + n.id },
              h('p', { class: 'hint', text: name + ' shows this fingerprint: ' }, h('span', { class: 'mono', id: 'clustercandprint-' + n.id, text: String(res.data.fingerprint || '') })),
              h('p', { class: 'hint', text: 'Open ' + name + '\'s own panel (Setup > Nodes on this network), check that it shows the same fingerprint, and type it here. If they differ, stop: it is not that node.' }),
              typed, h('p', { class: 'nscarryq', text: 'When someone from ' + name + ' opens this node:' }), choices, h('div', { class: 'row' }, trust)));
            typed.focus();
          });
        } }));
        cand.appendChild(h('div', { class: 'item nowrow clusteritem', id: rowId },
          h('div', { class: 'nowwords' }, h('div', { class: 'lname', text: name }), h('span', { class: 'navstate mono', text: nodeWhere(n) })), slot));
      });
      var removed = Array.isArray(d.removed) ? d.removed : [];
      if (!removed.length) return;
      body.appendChild(h('h3', { class: 'k', text: 'Removed from this cluster' }));
      var gone = h('div', { class: 'list', id: 'clusterremoved' });
      body.appendChild(gone);
      removed.forEach(function (x) {
        var name = String(x.name || 'a node'), by = String(x.by || 'an Owner');
        var row = h('div', { class: 'row' });
        var allow = h('button', { class: 'btn small', text: 'Allow again', 'aria-label': 'Allow ' + name + ' again', onclick: function () {
          row.textContent = '';
          var typed = h('input', { type: 'text', class: 'grow mono', id: 'clustertyped-' + x.n, autocomplete: 'off', spellcheck: 'false', 'aria-label': name + '\'s fingerprint, as its own panel shows it', placeholder: 'Its fingerprint, from its own panel' });
          row.appendChild(typed);
          row.appendChild(h('button', { class: 'btn small', text: 'Allow', onclick: function () {
            api('POST', '/api/fleet/allow', { n: x.n, epoch: x.epoch, typed: typed.value }).then(function (res) {
              if (res.ok) { sayAt(line, name + ' is allowed again here. It opens this node again once it is on the fleet list or accepted again.'); return look(); }
              if (res.status === 409) { sayAt(line, 'That removal was made again since this page asked. Here is the list as it is now.', true); return look(); }
              if (res.status === 404) { sayAt(line, 'That removal is gone already.', true); return look(); }
              sayAt(line, String(res.data.error || 'Something went wrong'), true);
            });
          } }));
          typed.focus();
        } });
        row.appendChild(allow);
        gone.appendChild(h('div', { class: 'item nowrow clusteritem', id: 'clusterremoved-' + x.n },
          h('div', { class: 'nowwords' }, h('div', { class: 'lname', text: name }),
            h('span', { class: 'navstate', text: x.from_peer ? 'Removed by ' + by + ', another node.' : 'Removed here by ' + by + '.' })), row));
      });
      var peers = [];
      removed.forEach(function (x) { if (x.from_peer && x.by && peers.indexOf(x.by) < 0) peers.push(x.by); });
      peers.forEach(function (by, i) {
        body.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn small grow', id: 'clusterallowby-' + i, text: 'Allow again everything ' + by + ' removed', onclick: function (e) {
          confirmRow('Allow again, on this node, every node that ' + by + ' removed?', 'Allow again', 'Keep', function () {
            act('POST', '/api/fleet/allow/by', { by: by }, function () { sayAt(line, 'Everything ' + by + ' removed is allowed again here.'); look(); });
          }, e.currentTarget);
        } })));
      });
    }
    setTimeout(function () { look(true); }, 0);
    return card;
  }
  // ---- The node sheet (2026-11-09) -------------------------------------------------------------------------------
  // A sheet from the top of the screen: the nodes on this network, how this node is, this device, and a few tools.
  // Nodes in the title bar opens it, and so does the pill (requested: "Make the new
  // swipe up panel what appears when a user clicks on the node selector at the top"; there is no swipe: "I do not
  // like the swipe up panel"). It closes with Close, Escape or a press on the dark around it. Inside the FireTab
  // launcher (it says so in its user agent) the strip keeps clear of the launcher's own swipe edge at the foot.
  var IN_LAUNCHER = /NXLXLauncher\//.test(navigator.userAgent);
  if (IN_LAUNCHER) document.documentElement.setAttribute('data-launcher', '');
  var nsWake = null, nsFrom = null;
  function nodeSheetShow(open, from) {
    var was = document.getElementById('nodesheetback'), nb = document.getElementById('nodesbtn');
    if (nb) nb.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) {
      S.nodeSheet = false;
      if (!was) return;
      was.parentNode.removeChild(was);
      if (nsFrom && nsFrom.isConnected) nsFrom.focus(); else { var p = document.getElementById('pill'); if (p) p.focus(); }
      nsFrom = null;
      return;
    }
    if (was) return;
    S.nodeSheet = true;
    nsFrom = from || document.activeElement;
    app.appendChild(nodeSheet());
    var c = document.getElementById('nsclose'); if (c) c.focus({ preventScroll: true });
  }
  function nodeSheet() {
    var st = S.status || {}, sys = st.system || {}, pl = st.player || {}, dev = S.device || {};
    var close = h('button', { class: 'btn small', id: 'nsclose', text: 'Close', onclick: function () { nodeSheetShow(false); } });
    var name = String(sys.name || '').replace(/^nxlx-/i, '') || sys.board || 'This node';
    var temp = typeof sys.temp_c === 'number' ? Math.round(sys.temp_c) + ' C' : '';
    var np = document.getElementById('np');
    var status = h('div', { class: 'list', id: 'nsstatus' },
      nowRow('ns-node', name, { chip: pl.running ? 'ready' : 'problem', text: location.host + (temp ? ' · ' + temp : '') + ' · ' + (pl.running ? 'The player is running.' : 'The player is not running.') }, null),
      nowRow('ns-playing', 'On the screen', { chip: null, text: (np && np.textContent) || 'Nothing.' }, null));
    var health = sysRows().filter(function (r) { return r.id === 'health'; })[0];
    if (health && rowShown(health)) status.appendChild(nowRow('ns-health', 'Health', sysState(health), canOp() ? ['Open', function () { nodeSheetShow(false); go('now/now'); }] : ['Open', function () { nodeSheetShow(false); openSys('health', 'index'); }]));
    var device = h('div', { class: 'list', id: 'nsdevice' },
      nowRow('ns-me', dev.name || 'This device', { chip: null, text: roleName(dev.role) + (dev.remote ? ' · remote support' : '') }, null),
      nowRow('ns-link', 'Connection', location.protocol === 'https:' ? { chip: 'ready', text: 'Secure (https).' } : { chip: 'check', text: 'Not secure (http): the node can be set up for https under Setup > Secure connection.' }, null));
    var tools = h('div', { class: 'nstools', id: 'nstools' },
      h('button', { class: 'btn', id: 'nsreload', text: 'Reload the panel', onclick: function () { location.reload(); } }));
    if (document.fullscreenEnabled) {
      var full = h('button', { class: 'btn', id: 'nsfull', 'aria-pressed': document.fullscreenElement ? 'true' : 'false', text: document.fullscreenElement ? 'Leave full screen' : 'Full screen', onclick: function () {
        var p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
        if (p && p.then) p.then(function () { nodeSheetShow(false); }, function () { sayAt(out, 'This browser did not allow full screen.', true); });
      } });
      tools.appendChild(full);
    }
    if ('wakeLock' in navigator) {
      var wake = h('button', { class: 'btn', id: 'nswake', 'aria-pressed': nsWake ? 'true' : 'false', text: nsWake ? 'Let the screen sleep' : 'Keep the screen on', onclick: function () {
        if (nsWake) { nsWake.release(); nsWake = null; wake.textContent = 'Keep the screen on'; wake.setAttribute('aria-pressed', 'false'); return; }
        navigator.wakeLock.request('screen').then(function (l) {
          nsWake = l; l.addEventListener('release', function () { if (nsWake === l) nsWake = null; });
          wake.textContent = 'Let the screen sleep'; wake.setAttribute('aria-pressed', 'true');
        }, function () { sayAt(out, 'This browser did not allow keeping the screen on.', true); });
      } });
      tools.appendChild(wake);
    }
    if (can('full')) tools.appendChild(h('button', { class: 'btn', id: 'nslook', text: 'Look', onclick: function () { nodeSheetShow(false); go('setup/look'); } }));
    var logout = h('button', { class: 'btn', id: 'nslogout', text: 'Log out', onclick: function () { logOutHere(logout, 'Log out on this device? The node forgets it. You will need a code, a link or the PIN to get back in.'); } });
    tools.appendChild(logout);
    var out = h('div', { class: 'msg inmsg', id: 'nsmsg', role: 'status' });
    var ver = h('p', { class: 'k nsver', id: 'nsversion', text: 'nxlx.mastercontrol' });
    api('GET', '/api/system').then(function (r) { if (r.ok && r.data && r.data.version && ver.isConnected) ver.textContent = 'nxlx.mastercontrol ' + r.data.version; });
    // The node this device is looking at comes first, then the others on the network, this device and the tools (the owner,
    // 2026-11-11: "Move the details about the active node ... to the top of the Nodes panel"). Each section is a block of
    // its own under a real heading, set apart from the one before ("section headers like 'this node' are not clearly
    // defining their sections"). Nodes in the title bar opens it, and so does the pill.
    var bar = h('div', { class: 'nsbar' }, h('h2', { id: 'nshead', text: nodesShown() ? 'Nodes' : 'This node' }), close);
    var sec = function (id, title, kids) {
      return h('section', { class: 'nssec', id: 'nssec-' + id, 'aria-labelledby': 'nshd-' + id }, h('h3', { class: 'nshd', id: 'nshd-' + id, text: title }), kids);
    };
    var box = h('div', { class: 'nssheet', id: 'nodesheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'nshead' },
      bar,
      sec('node', 'This node', status),
      nodesShown() ? sec('nodes', 'Nodes on this network', nodesPanel()) : null,
      sec('device', 'This device', device),
      sec('tools', 'Tools', [tools, out]), ver);
    var back = h('div', { class: 'nsback', id: 'nodesheetback', onclick: function (e) { if (e.target === back) nodeSheetShow(false); },
      onkeydown: function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); nodeSheetShow(false); return; }
        // Tab stays in the sheet (it is a modal dialog): past the last control it goes round to the first, and back
        if (e.key !== 'Tab') return;
        var f = Array.prototype.filter.call(box.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'), function (x) {
          return !x.disabled && x.tabIndex >= 0 && x.getClientRects().length > 0;
        });
        if (!f.length) return;
        var a = document.activeElement, first = f[0], last = f[f.length - 1];
        if (e.shiftKey ? (a === first || !box.contains(a)) : (a === last || !box.contains(a))) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      } }, box);
    keepScroll(back, { box: box });
    return back;
  }
  // Nodes in the title bar opens the This node sheet at its list of nodes, and closes it again (the owner, 2026-11-09:
  // the list used to open inside the title bar, which then grew past a quarter of a phone and scrolled with the page)
  function nodesToggle() {
    if (document.getElementById('nodesheetback')) return nodeSheetShow(false);
    nodeSheetShow(true, document.getElementById('nodesbtn'));
  }
  // A scroll over a box that sits over the page stays in the box: it scrolls the box while the box has further to
  // go, and then nothing, never the page behind it (the owner, 2026-11-09: "i notice the page underneath moving").
  // overscroll-behavior does that only for a box that can scroll; a short one hands the wheel and the finger to the
  // page, so they are held here. el: where the wheel and the finger are listened to; o.box: the box that scrolls (el
  // itself by default; over el but outside the box, as on a dialog's backdrop, nothing scrolls at all); o.when: only
  // while it says so (the strip, while More is open). A list or a text box inside the box that can still scroll that
  // way takes the scroll first, as the box itself does; a slider keeps its own drag; Ctrl with the wheel (zoom) is
  // left alone.
  function keepScroll(el, o) {
    o = o || {};
    var box = o.box || el, y = null;
    function held(e, dy) {
      if (o.when && !o.when()) return false;
      var t = e.target;
      if (t && t.closest && t.closest('input[type=range]')) return false;
      if (!box.contains(t)) return true;
      if (!dy) return false;
      // from what is under the pointer or the finger up to the box: the first that can still go that way scrolls
      // (a list or a text box inside the box, or the box itself); when none can, the scroll is held
      for (var e2 = t.nodeType === 1 ? t : t.parentElement; e2; e2 = e2.parentElement) {
        var can = e2 === box || (e2.scrollHeight > e2.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e2).overflowY));
        if (can && (dy > 0 ? e2.scrollTop + e2.clientHeight < e2.scrollHeight - 1 : e2.scrollTop > 0)) return false;
        if (e2 === box) break;
      }
      return true;
    }
    el.addEventListener('wheel', function (e) { if (!e.ctrlKey && held(e, e.deltaY)) e.preventDefault(); }, { passive: false });
    el.addEventListener('touchstart', function (e) { y = e.touches.length === 1 ? e.touches[0].clientY : null; }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      if (y === null || e.touches.length !== 1) return;
      var now = e.touches[0].clientY, dy = y - now;
      y = now;
      if (held(e, dy) && e.cancelable) e.preventDefault();
    }, { passive: false });
    return el;
  }
  function nodesPanel() {
    var full = can('full');
    var list = h('div', { class: 'list', id: 'nodeslist' }, h('div', { class: 'hint', text: 'Looking for nodes on this network...' }));
    var self = h('p', { class: 'hint', id: 'nodesself' });
    var disc = h('div', { class: 'row', id: 'nodesdiscrow' });
    var hoMsg = h('div', { class: 'msg inmsg', id: 'nodesmsg', role: 'status' });
    var note = h('p', { class: 'hint', id: 'nodesnote', text: NODES_NOTE });
    var selfId = null;
    var pop = h('div', { class: 'nodespop', id: 'nodespop' },
      self, hoMsg, list, note,
      disc,
      h('div', { class: 'row' },
        h('button', { class: 'btn small grow', id: 'nodesagain', text: 'Look again', onclick: look })));
    function line(n, groupsId, groupsName, mem) {
      var name = n.name || 'A node with no name', where = nodeWhere(n), host = nodeHost(n);
      var conflict = groupsId[n.id] > 1 || groupsName[String(n.name || '').toLowerCase()] > 1;
      var was = mem[n.id] && (mem[n.id].address !== n.address || mem[n.id].port !== n.port) ? mem[n.id] : null;
      var state = conflict ? { chip: 'problem', text: 'Two nodes answer as this one. Check them before opening either.' }
        : n.https !== true ? { chip: 'check', text: 'No secure connection yet, so it is not opened from here.' }
        : !host || !nodePort(n.port) || !nodeId(n.id) ? { chip: 'check', text: 'Its address is not one of this network\'s, so it is not opened from here.' } : null;
      var url = !state ? 'https://' + host + (n.port !== 443 ? ':' + n.port : '') + '/' : null;
      var chip = h('span', { class: 'chip' }), words = h('span', { class: 'navstate' });
      showState(chip, words, state || { chip: null, text: '' });
      // D132 slice 5: a node this node trusts opens signed in (a one-time ticket, then a form to that node); a device that
      // came here from another node opens nothing further (nothing chains); any other node asks for its own PIN, as before
      var signed = url && ho.may && n.carry === true, open = null;
      if (url && !ho.carried) open = signed
        ? h('button', { class: 'btn small', text: 'Open', 'aria-label': 'Open ' + name + ' signed in, in a new tab', onclick: function () { nodeHandOver(n, name, url, selfId, hoMsg); } })
        : h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', text: 'Open', 'aria-label': 'Open ' + name + ' in a new tab',
          onclick: function () { if (!conflict) nodesRemember(n); } });
      var how = !url || ho.carried ? null : signed ? 'Opens signed in, without its PIN' : ho.may ? 'Asks for its own PIN' : null;
      return h('div', { class: 'item nowrow nodesrow', id: 'node-' + String(n.id).replace(/\W/g, '') + '-' + String(n.address).replace(/\W/g, '-') },
        h('div', { class: 'nowwords' },
          h('div', { class: 'lname', text: name }),
          h('span', { class: 'navstate mono nodeswhere', text: where }),
          h('span', { class: 'navstate', text: [NODE_TIERS[n.tier], n.version].filter(Boolean).join(' · ') }),
          state ? words : null,
          how ? h('span', { class: 'navstate nodeshow', text: how }) : null,
          was ? h('span', { class: 'navstate nodesmoved', text: 'Its address changed: you opened it at ' + nodeWhere(was) + ' before.' }) : null),
        h('div', { class: 'row' }, state ? chip : null, open));
    }
    var ho = { may: false, carried: false };
    function draw(r) {
      list.textContent = ''; disc.textContent = '';
      if (!r.ok) { list.appendChild(h('div', { class: 'hint', text: 'The list could not be read from this node. Try again.' })); return; }
      var d = r.data || {}, dv = d.discovery || {}, nodes = d.nodes || [], mem = nodesMemory();
      self.textContent = d.self && d.self.name ? 'This node: ' + d.self.name : '';
      selfId = d.self && nodeId(d.self.id) ? d.self.id : null;
      var hv = d.handover && typeof d.handover === 'object' ? d.handover : {};
      ho = { may: hv.may === true && !!selfId, carried: hv.carried === true };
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
        .forEach(function (n) { list.appendChild(line(n, groupsId, groupsName, mem)); });
      if (!dv.on) list.appendChild(h('div', { class: 'state', id: 'nodesoff', text: 'Looking for other nodes is off on this node' + (full ? '.' : ': the owner can switch it on here.') }));
      else if (!nodes.length) list.appendChild(h('div', { class: 'state', id: 'nodesnone', text: 'No other node answers on this network.' + (dv.detail ? ' ' + dv.detail : '') }));
      if (d.error) list.appendChild(h('div', { class: 'hint', text: String(d.error) }));
      if (full) disc.appendChild(h('button', { class: 'btn small', id: 'nodesdisc', text: dv.on ? 'Stop looking for nodes' : 'Look for nodes', onclick: function (e) {
        nodesDiscovery(!dv.on, e.currentTarget, look);
      } }));
    }
    function look() { api('GET', '/api/nodes').then(function (r) { if (pop.isConnected) draw(r); }); }
    look();
    return pop;
  }
  var NAV_ID = /^(side-|sub-|tab-|nav-)/;
  // The menus are drawn again in place (another column of the build was chosen, or a page of Setup was opened): the
  // item that was pressed is found again by its id and keeps the cursor; if it is not shown at this width any more,
  // the screen itself takes it. focus: the id of what had the cursor, when the caller has already replaced it.
  function redrawChrome(focus) {
    focus = focus || (document.activeElement && document.activeElement.id);
    var c = chrome(S.tab === 'system' && !!document.getElementById('syspage'));
    ['wshead', 'wssub', 'wsside', 'wstabs'].forEach(function (id, i) {
      var old = document.getElementById(id), now = [c.head, c.sub, c.side, c.tabs][i];
      if (old) old.parentNode.replaceChild(now, old);
    });
    var main = document.getElementById('wsmain');
    if (main) main.setAttribute('data-screen', c.key);
    S.menu = menuKey();
    markArea();
    keepNavCursor(focus);
    patchLive();
  }
  function keepNavCursor(focus) {
    if (!focus || !NAV_ID.test(focus)) return;
    var back = document.getElementById(focus), main = document.getElementById('wsmain');
    if (back && back.offsetParent) back.focus({ preventScroll: true });
    else if (main) main.focus({ preventScroll: true });
  }
  // The cursor when the layout changes with the panel's width. An item of a menu that had the cursor and is not
  // shown any more (the area's tab at the foot when the rail comes, a screen's tab when its area becomes a desk)
  // hands it to the item that stands for it, or to the screen; it is never left nowhere.
  var navFocus = '';
  function fixCursor() {
    var a = document.activeElement;
    if (!navFocus || (a && a !== document.body && a.getClientRects().length)) return;
    var was = navFocus, m = /^(side|tab)-(\w+)$/.exec(was), key = screenKey().split('/'), el = null;
    if (m) el = document.getElementById((m[1] === 'side' ? 'tab-' : 'side-') + m[2]);
    else if (/^sub-\w+-desk$/.test(was)) el = document.getElementById('sub-' + key.join('-'));
    else if (/^sub-/.test(was)) el = document.getElementById('sub-' + key[0] + '-desk');
    if (!el || !el.getClientRects().length) el = document.getElementById(was);
    if (!el || !el.getClientRects().length) el = document.getElementById('wsmain');
    if (el) el.focus({ preventScroll: true });
  }
  // iPhone and iPad (WebKit on iOS) only, a no-op everywhere else. The owner, 2026-11-09, in the Home Screen app on an
  // up-to-date iPhone: the strip came away from the foot and scrolled with the page, on Now and on Play, each time with
  // a text box, a dropdown or the Nodes list just used. iOS can leave the visual viewport offset after the keyboard or
  // a picker has gone (visualViewport.offsetTop not back to 0, or its height not the window's again), and the sticky
  // strip and title bar are then laid out against the wrong viewport. When the keyboard is gone (nothing is being typed
  // in) and the viewport still disagrees with the window, the page is nudged (a scroll of one pixel there and back) and
  // the two bars are laid out again (a class on them for one frame). A pinch zoom is left alone: there the viewport is
  // smaller on purpose. Each nudge is counted on the root (data-vvfix) for the tests.
  var IOS_WEBKIT = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  (function () {
    var vv = window.visualViewport;
    if (!IOS_WEBKIT || !vv) return;
    var wait = null;
    function typing() {
      var a = document.activeElement;
      return !!(a && (a.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !/^(button|checkbox|radio|range|color|file|submit|reset)$/.test(a.type || ''))));
    }
    function settle() {
      wait = null;
      if (typing() || vv.scale > 1.01) return;
      if (Math.abs(vv.offsetTop) < 1 && Math.abs(vv.height - window.innerHeight) < 2) return;
      var x = window.scrollX, y = window.scrollY;
      window.scrollTo(x, y > 0 ? y - 1 : y + 1);
      window.scrollTo(x, y);
      var bars = document.querySelectorAll('.wsdock, .wshead');
      Array.prototype.forEach.call(bars, function (b) { b.classList.add('vvfix'); });
      void document.body.offsetHeight;
      requestAnimationFrame(function () { Array.prototype.forEach.call(bars, function (b) { b.classList.remove('vvfix'); }); dockHeight(); });
      var root = document.documentElement;
      root.setAttribute('data-vvfix', String((+root.getAttribute('data-vvfix') || 0) + 1));
    }
    function later() { clearTimeout(wait); wait = setTimeout(settle, 350); }
    document.addEventListener('focusout', later, true);
    document.addEventListener('change', later, true);         // a dropdown's picker closes with its choice
    vv.addEventListener('resize', later);
    vv.addEventListener('scroll', later);
    window.addEventListener('pageshow', later);
  })();
  var dockWatch = null, widthWatch = null;
  function dockHeight() {           // how tall the strip and the tabs are: what floats above them (a message) clears them
    var d = document.getElementById('wsdock');
    if (d) document.documentElement.style.setProperty('--dock', d.offsetHeight + 'px');
    // and how tall the title bar and the screen tabs are while they stay at the top: what sticks under them starts
    // below them, and what is scrolled to or focused is kept clear of them (scroll-padding in app.css). Their real
    // heights (a Signal title bar is a fraction of a pixel over a whole number). On a phone a title bar taller than a
    // quarter of the window (a long job line, large text) is let go and scrolls with the screen.
    var root = document.documentElement.style, t = document.getElementById('wshead'), s = document.getElementById('wssub');
    if (t) {
      var th = t.getBoundingClientRect().height, wsp = document.getElementById('wsp');
      if (t.parentNode) t.parentNode.classList.toggle('headfree', !!wsp && wsp.clientWidth < 600 && th > window.innerHeight / 4);
      root.setProperty('--head', (getComputedStyle(t).position === 'sticky' ? th : 0) + 'px');
    }
    root.setProperty('--sub', (s && getComputedStyle(s).position === 'sticky' ? s.getBoundingClientRect().height : 0) + 'px');
    moreBelow();
  }
  function render() {
    markArea();
    stopTimers();
    keepNetForm();
    keepSyncForm();
    var a = document.activeElement, focus = a && a.id, at = indexAt();
    var held = dock && a && dock.el.contains(a) ? a : null;      // a control of the strip, which is kept across the redraw
    // the open Nodes sheet is kept across the redraw too, where it was scrolled to and with the cursor where it was
    // (built again, it went back to its top and asked for the nodes again, under the finger)
    var nsKept = S.nodeSheet ? document.getElementById('nodesheetback') : null;
    var nsTop = nsKept ? nsKept.querySelector('#nodesheet').scrollTop : 0, nsFocus = nsKept && a && nsKept.contains(a) ? a : null;
    app.textContent = '';
    if (!S.device) { S.landing = true; S.nodeSheet = false; dock = null; app.appendChild(connect()); return; }
    // Where a device starts when the page is first loaded or the device has just been paired (nobody already on
    // another screen is ever moved): an owner or an operator on Now, what is on and what needs them (the owner,
    // 2026-11-07: "open on Now"); a guest on the Room area (room.js) while its module is on.
    var landing = S.landing !== false;
    if (S.modules.length) S.landing = false;      // decided once the modules are known, not by a render that came before them
    if (landing && canOp() && hasScreen('now/now')) S.tab = 'now';
    else if (window.mctlRoom && moduleOn('room') && landing && !can('full')) S.tab = 'room';
    settle();
    markArea();        // again: the screen may just have been decided
    var desk = S.tab === 'system' ? system() : areaDesk();
    if (S.tab !== 'system') S.last[S.tab] = screenKey();
    var c = chrome(S.tab === 'system' && !!desk.querySelector('#syspage'));      // after the screen: a page that could not be opened has become the index by now
    S.menu = menuKey();
    markArea();
    // (one message line for the whole build, above its columns: say() writes to the first it finds)
    app.appendChild(h('div', { class: 'shell wsp', id: 'wsp' }, supportBanner(), visitBanner(), tzBanner(),
      h('div', { class: 'frame' }, c.head, c.side, c.sub,
        h('main', { class: 'ws', id: 'wsmain', 'data-screen': c.key, tabindex: -1 },
          h('div', { id: 'msg', class: 'msg' + (S.msgErr ? ' err' : ''), role: 'status', text: S.msg }), desk),
        h('div', { class: 'wsdock', id: 'wsdock' }, transport(), c.tabs))));
    if (S.sheet) app.appendChild(heldSheet());
    if (S.nodeSheet && nsKept) {
      app.appendChild(nsKept);
      nsKept.querySelector('#nodesheet').scrollTop = nsTop;
      if (nsFocus) nsFocus.focus({ preventScroll: true });
    } else if (S.nodeSheet && !document.getElementById('nodesheetback')) app.appendChild(nodeSheet());
    markArea();        // once more, now that the columns are on the page
    patchLive();
    dockHeight();
    indexKeep(at);
    if (window.ResizeObserver) {
      if (dockWatch) dockWatch.disconnect();
      dockWatch = new ResizeObserver(dockHeight); dockWatch.observe(document.getElementById('wsdock'));
      if (document.getElementById('wshead')) dockWatch.observe(document.getElementById('wshead'));
      if (!dockHeight.onResize) { dockHeight.onResize = true; window.addEventListener('resize', dockHeight); }     // a window that changes height
      if (widthWatch) widthWatch.disconnect();
      widthWatch = new ResizeObserver(function () { markArea(); fixCursor(); }); widthWatch.observe(document.getElementById('wsp'));
    }
    // the menu item or the strip's control that was pressed keeps the cursor across the redraw
    if (held && held.offsetParent && !held.disabled) held.focus({ preventScroll: true });
    else keepNavCursor(focus);
  }
  function start() { loadAll().then(function () { if (S.device) render(); else render(); loadTz(); }); }

  // The page the new panel asked for (D162): a screen of an area ("shape/picture") or a page of Setup by its id.
  function openVisit(id) {
    if (id.indexOf('/') > 0) {
      if (screenList().some(function (x) { return x.key === id; })) go(id);
      else { S.tab = 'system'; S.sys = null; render(); }
      return;
    }
    var row = sysRows().filter(function (x) { return x.id === id; })[0];
    if (row && rowShown(row)) openSys(id, 'index');
    else { S.tab = 'system'; S.sys = null; render(); }
  }

  // A guest link carries its token in the URL fragment, which is never sent to the server in a request line.
  function boot() {
    S.booting = true;       // until boot has decided which panel this is (D178): the https notice waits for it
    // A scanned QR code carries a join code or the box's PIN in the address fragment (never sent to any server);
    // keep it for the connect screen and take it out of the address bar and history at once.
    var scanned = /^#(code|pin)=([0-9]{6})$/.exec(location.hash);
    if (scanned) { S.scanned = { kind: scanned[1], value: scanned[2] }; history.replaceState(null, '', location.pathname); }
    if (history.state && history.state.sys) history.replaceState(null, '');   // a reload starts on Live, like every other reload
    // Back from the new panel (D155, D178): its "Classic panel" links here with #classic, and this browser keeps the
    // choice of the classic panel. This visit stays here even where storage is blocked.
    var chose = location.hash === '#classic';
    if (chose) {
      try { localStorage.setItem(PANEL_KEY, 'classic'); } catch (e) { /* storage blocked: classic for this visit only */ }
      history.replaceState(null, '', location.pathname);
    }
    // A page of Setup the new panel does not have yet (D162): /#classic=<page> opens that page here for this visit,
    // and the choice of panel is kept, so the node's address still opens the new panel. A page this device does not
    // have opens the Setup index.
    var visit = /^#classic=([a-z]+(?:\/[a-z]+)?)$/.exec(location.hash);
    if (visit) {
      history.replaceState(null, '', location.pathname);
      S.visit = visit[1];
      try { S.visitBack = sessionStorage.getItem('mctl.visit') === '1'; sessionStorage.removeItem('mctl.visit'); } catch (e) { S.visitBack = false; }
    }
    window.addEventListener('popstate', function (e) {     // the phone's back gesture: from a page of Setup to the index
      if (S.visitLeaving) { visitStep(); return; }         // (on the way back to the new panel: through this visit's steps)
      if (!S.device) return;
      var id = (e.state && e.state.sys) || null;
      if (id) { S.tab = 'system'; S.sys = id; S.msg = ''; S.sysFrom = null; }       // (the ids are those of the old System pages; render() finds the page that is a column of an area)
      else leaveSysPage();
      render();
      window.scrollTo(0, 0);
      focusScreen();
    });
    var m = /^#token=([A-Za-z0-9_-]+)$/.exec(location.hash);
    var first = m ? api('POST', '/api/session', { token: m[1] }).then(function () { history.replaceState(null, '', location.pathname); }) : Promise.resolve();
    first.then(function () { return api('GET', '/api/status', undefined, 8000); }).then(function (r) {
      if (r.ok) {
        return (visit || chose ? Promise.resolve(false) : nextPanelWanted('', r.data && r.data.system && r.data.system.board)).then(function (gone) {
          if (gone) return undefined;
          S.booting = false;
          S.device = r.data.device; S.status = r.data;
          return loadAll().then(render).then(function () { if (visit) openVisit(visit[1]); }).then(loadTz);
        });
      }
      return api('GET', '/api/hello', undefined, 8000).then(function (h2) {
        S.hello = h2.ok && h2.data && typeof h2.data === 'object' ? h2.data : null; S.remote = !!(S.hello && S.hello.remote);
        // not paired, on the new panel by default or by choice: its Connect screen, with a scanned code (D174, D178).
        // Support through the tunnel signs in here.
        var keep = S.scanned ? '#' + S.scanned.kind + '=' + S.scanned.value : '';
        return (S.remote || visit || chose ? Promise.resolve(false) : nextPanelWanted(keep, S.hello && S.hello.board)).then(function (gone) {
          if (gone) return;
          S.booting = false;
          if (r.status === 403 && r.data && r.data.https) httpsNotice(r.data);       // (said once this panel stays, D178)
          render();
        });
      });
    });
    setInterval(poll, 1000);
    document.addEventListener('input', function (e) { if (e.target && e.target.type === 'range') fillRanges(); }, true);
    // a slider that was just built, or put back, is filled before it is painted (the observer runs at the end of the
    // turn that changed the page)
    if (window.MutationObserver) new MutationObserver(fillRanges).observe(app, { childList: true, subtree: true });
    setInterval(fillRanges, 250);
    // A part of the page that was not delivered at first and has arrived now (load.js): draw with it. Only on a
    // paired page that has drawn (never under a PIN being typed), and not under somebody's hands: render() empties
    // the page and keeps only the Network and the Boxes-in-step fields, so a name being typed, a list that is open,
    // a question waiting for its answer (confirmRow) or a slider being dragged would be gone. Then the drawing
    // waits: it looks again when the field is left, and a few times a second for the rest.
    var late = null;
    function busy() { return pressing() || inUse(app); }
    function drawLate() {
      clearTimeout(late);
      late = null;
      if (!S.device || !app.firstChild) return;
      if (busy()) { late = setTimeout(drawLate, 400); return; }
      render();
    }
    document.addEventListener('mctlfile', drawLate);
    // Where an area's screens stand side by side none of them is "the open one" to the eye, but one of them is what
    // a narrower panel would show alone: the column that was last used. So a window made narrower keeps the field
    // that is being typed in on the page, with what was typed.
    function used(e) {
      var t = e.target, col = t && t.closest && t.closest('main.ws > .desk > .deskcol[data-col]');
      if (e.type === 'focusin') navFocus = t && t.id && NAV_ID.test(t.id) ? t.id : '';
      if (!col || S.tab === 'system' || !S.device) return;
      var part = col.getAttribute('data-col');
      if (part !== S.part[S.tab] && hasScreen(S.tab + '/' + part)) showPart(part);
    }
    document.addEventListener('focusin', used, true);
    document.addEventListener('pointerdown', used, true);
    // (an item of a menu that lost the cursor while it was still shown was left on purpose: nothing to hand on)
    document.addEventListener('focusout', function (e) { if (e.target && e.target.id === navFocus && e.target.getClientRects && e.target.getClientRects().length) navFocus = ''; }, true);
    // (after the moment in which the cursor is nowhere: it may be on its way to the next field)
    document.addEventListener('focusout', function () { if (late) { clearTimeout(late); late = setTimeout(drawLate, 0); } }, true);
  }
  boot();
  // The last statement of the file, read by load.js (data-gives in index.html): the file was read as a program and
  // ran to the point where the panel was started. A file the browser cannot read as a program (a syntax error after
  // a merge, a browser too old for it), or one that stops before here, leaves this unset, and the page says so
  // instead of staying empty. What goes wrong later, in an answer from the box, is not seen by this.
  window.mctlApp = true;
})();
