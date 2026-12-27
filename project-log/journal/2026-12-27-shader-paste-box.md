<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-27, Paste code: the review's fixes (D184)

- At 390 px a refusal of two lines moved the fields 16 px: the line under each field now keeps two lines of room under 600 px, and longer words are laid over the gap below. Add keeps 96 px while it says Adding...
- A bundled shader's name is refused with the name as typed, with no capital and no `.fs` added. A request with no answer says the node may have added the shader, and closing the form reads the list again.
- `next-shader-paste.js` also covers 390 x 560, a double submit, Escape and back during a request, the 500 ms guard of Replace, a bundled name, a lost connection, the 20 s limit, and an Operator using the form.

## 2026-12-27, Paste code in the Library, and the Non-commercial mark (D184)

- New panel only: `#nxlibpaste` and the form `#nxsppaste` in `mctl/web/next.html`, `next.js` and `next.css`; the contract is in `mctl/PANEL.md`. No change on the node's side.
- Add, Paste code and Refresh share one line. Refresh is 96 px wide under every kind, so it does not move when Paste code appears; Add is narrower under Shaders than under the other kinds, and `next-library.js` now allows that one difference. From 760 px the buttons' column is 360 px (was 296), so three buttons fit.
- Several notes of the node are read with a tap on the line under Add, as the results of several files are (D177), since three lines on a phone do not hold them all.
- Tests: the new `tests/ui/next-shader-paste.js` (the node's real paste at 390, 820 and 1440, the roles, a refusal at each place, Replace, the notes, the mark, an address that is not http), two tests in `tests/test_next_panel.py` and `tests/test_shaders.py` (the licences and words shared with the node; a marked shader is played by Auto), and a line in `next-lean.js` (no Paste code on a Pi 3).
- Found and left: `next.js` has two functions named `shown`, the later one (a number as text, in FX) replacing the one that says whether an element is in view, so the check for a calm moment before a new release (D168) never sees an open question or an unsaved Startup by it. It needs its own fix.
- Not proven: a phone's own paste and keyboard, Safari and iOS, code copied from either site, and a real node.
