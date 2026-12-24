// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The panel's service worker (D151, docs/WEBAPP.md). It does one small thing: when the panel is opened from the home
// screen and the node cannot be reached (this phone is off the venue's network, or the node is off), it shows a plain
// page that says so, with a button to try again, instead of the browser's error page.
//
// What it never does:
//   * It touches only a page being opened (a "navigate" request) and the two files of the away page, from a GET to
//     this node. Scripts, style sheets, pictures, fonts and every /api/ call go straight to the node as if there were
//     no worker: nothing of the panel is kept, so no old panel can ever be shown after an update, and nothing per
//     person (a status, a preview, a code, a list of devices) is ever stored.
//   * It never keeps a page it fetched. The only things in its cache are the two files of the "away" page, put there
//     when the worker is installed.
//   * It never hides the browser's own page for good: the away page links to a request the worker leaves alone (below).
//   * It never decides that a slow node is away. The away page is shown only when the browser reports that the
//     request failed; a node that answers late (a loaded Pi, a phone that has just rejoined Wi-Fi) is waited for.
//   * It does not run over plain http (a browser refuses it there, and the page does not ask).
//
// The node writes the name of its release in place of the word below, so a new release is a different file: the
// browser installs it, it takes over at once, and it deletes every cache that is not its own. A node that no longer
// has this file (answers 404 or 410 for /sw.js) makes the worker remove itself and its caches.
'use strict';

var RELEASE = '__RELEASE__';
var CACHE = 'nxlx-shell-' + RELEASE;
var SHELL = ['/away.html', '/away.css'];

function cached(path) {
  return caches.open(CACHE).then(function (cache) { return cache.match(path); });
}

// The worker cannot tell why a page did not come (J-202): the browser gives it the same bare error (a TypeError with
// no reason) for a node that is off or booting, a network that is not the node's, a name that does not resolve, a
// refused or cut connection, and a certificate this device does not trust; and it must say whether it answers a page
// before the request has gone out. So a page that does not come gets the away page every time, and the away page has a
// second link, to the node's first page with the word below in its address: that one request the worker leaves alone (no
// answer from it), so the browser shows its own page, a certificate warning too. The panel's pages read no query, so
// the word changes nothing when the node answers. The worker keeps no state for it.
var DIRECT = 'nxlx-sw=browser';

function direct(url) {
  return url.search.slice(1).split('&').indexOf(DIRECT) >= 0;
}

function away() {
  return cached('/away.html').then(function (r) {
    return r || new Response('The node cannot be reached.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  });
}

// Does the node still serve this worker? Only a plain "gone" (404 or 410) removes it: a network failure, a 5xx or
// anything else says nothing, and the worker stays.
function gone() {
  return caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n.indexOf('nxlx-shell-') === 0; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.registration.unregister(); });
}
function check() {
  return fetch('/sw.js', { cache: 'no-store' }).then(function (r) {
    return r && (r.status === 404 || r.status === 410) ? gone() : undefined;
  }, function () { return undefined; });
}

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }).then(check));
});

self.addEventListener('fetch', function (event) {
  var req = event.request, url = new URL(req.url);
  // only a GET to this node that is not the API (a download link opens as a navigation too)
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.indexOf('/api/') === 0) return;
  if (req.mode === 'navigate') {
    // the away page's second link: the browser's own page, whatever it is (the worker does not answer)
    if (direct(url)) return;
    // the node first, always; the away page only when the request fails. A page that comes is the real one.
    event.waitUntil(check());
    event.respondWith(fetch(req).catch(away));
  } else if (SHELL.indexOf(url.pathname) >= 0) {
    // the away page's own style sheet: from the node when it answers, from the cache when it does not
    event.respondWith(fetch(req).catch(function () {
      return cached(url.pathname).then(function (r) { return r || new Response('', { status: 503 }); });
    }));
  }
});
