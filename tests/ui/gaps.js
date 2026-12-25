// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// How the parts of a Setup form stand against each other (D182): the options of a choice stand directly under it,
// only the ones it has, and no room is kept for the others, so with a choice that has none the next part starts
// right after the control. Used by the next-setup-*.js checks.
//
//   gaps(sels)      run in the page: for the parts named (selectors, in the order they stand), the space from the
//                   foot of each one shown to the top of the next one shown, in px
//   SPACING         the most space two parts of a page or a popup stand apart (the gap of a popup's column, 12 px)
//   stacked(sel)    run in the page: the same, for every part the selector finds, in the order they stand
//   near(g, what)   asserts that every gap is between 0 and SPACING
//   emptyBoxes()    run in the page: the boxes of the open Setup page and its open popups that are taller than
//                   SPACING and show nothing (a part hidden by visibility, or a box kept tall with no part shown in it)
'use strict';

const assert = require('assert');

const SPACING = 12;

/* eslint-disable no-undef */
function gaps(sels) {
  const shown = sels.map((s) => document.querySelector(s)).filter((e) => e && e.getClientRects().length);
  const out = [];
  for (let i = 1; i < shown.length; i++) out.push(Math.round(shown[i].getBoundingClientRect().top - shown[i - 1].getBoundingClientRect().bottom));
  return out;
}
function stacked(sel) {                    // the same, for every part a selector finds, in the page's order
  const shown = Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length);
  const out = [];
  for (let i = 1; i < shown.length; i++) out.push(Math.round(shown[i].getBoundingClientRect().top - shown[i - 1].getBoundingClientRect().bottom));
  return out;
}
function emptyBoxes() {
  const SP = 12, out = [];
  const roots = [document.querySelector('#nxsetpage .nx-pg:not([hidden])')]
    .concat(Array.from(document.querySelectorAll('.nx-sheet:not([hidden])')).filter((s) => s.closest('#nx-setup') || /^nx(sc|pj|ps|gp)/.test(s.id)))
    .filter(Boolean);
  const name = (e) => '#' + (e.id || '') + '.' + String(e.className || e.tagName).replace(/ /g, '.') + (e.getAttribute('data-key') ? '[' + e.getAttribute('data-key') + ']' : '');
  roots.forEach((root) => {
    root.querySelectorAll('*').forEach((e) => {
      if (!e.getClientRects().length) return;
      const r = e.getBoundingClientRect();
      if (r.height <= SP) return;
      // (a part whose own room is the message of a line, read out or shown: message lines keep their room)
      // (and a row a question stands over, which keeps its place under the question)
      // (and the lines of a row's words, each of which keeps its height whatever it says, beside the row's name)
      // (Network's note of how to reach the node while a change waits, #nxnetnote, is a message line too)
      // (and This node.s keep row, which comes from a try and goes on the node.s timer: a message, D182)
      if (e.closest('.nx-padmsg, [role="status"], .nx-msgroom, .nx-qover, .nx-asking, .nx-n, #nxnetnote, [data-key="nd-keep"]')) return;
      if (getComputedStyle(e).visibility === 'hidden') {
        // (one beside the other parts of a row, a QR code of no code yet, keeps no room of the page's height)
        const p = e.parentElement, ps = p && getComputedStyle(p);
        const beside = ps && ps.display.indexOf('flex') >= 0 && ps.flexDirection.indexOf('row') === 0 && !ps.flexWrap.startsWith('wrap');
        if (!beside && (!p || ps.visibility !== 'hidden')) out.push(name(e) + ' is hidden by visibility and ' + Math.round(r.height) + ' px tall');
        return;
      }
      if (['IMG', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'svg', 'CANVAS', 'VIDEO', 'OUTPUT', 'PRE'].includes(e.tagName)) return;
      const text = (e.innerText || '').trim();        // (what is shown: a part out of the layout has no innerText)
      const kids = Array.from(e.children).filter((c) => c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden');
      const ctl = Array.from(e.querySelectorAll('img, input, select, button, svg, canvas')).some((c) => c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden');
      if (!text && !kids.length && !ctl) { out.push(name(e) + ' shows nothing and is ' + Math.round(r.height) + ' px tall'); return; }
      // (a box kept taller than what it shows: the room of options its choice does not have)
      // (not a scroller nor a part that grows to fill its popup, which are as tall as the window by design)
      const cs = getComputedStyle(e);
      if (kids.length && cs.display.indexOf('flex') >= 0 && cs.flexDirection === 'column' && !/auto|scroll/.test(cs.overflowY) && !(parseFloat(cs.flexGrow) > 0)) {
        const span = kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top;
        if (r.height - span > SP + 0.5) out.push(name(e) + ' is ' + Math.round(r.height) + ' px tall for ' + Math.round(span) + ' px shown');
      }
    });
  });
  return out;
}
/* eslint-enable no-undef */

function near(g, what) {
  assert(g.length && g.every((x) => x >= 0 && x <= SPACING), what + ': the parts stand ' + JSON.stringify(g) + ' px apart, at most ' + SPACING);
}

module.exports = { gaps, stacked, emptyBoxes, near, SPACING };
