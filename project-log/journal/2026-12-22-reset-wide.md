<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's wide frames and the iPhone fixes (D164)

- Landscape from 760 px: the tabs beside the strip, the column the full width, the pads on the left of Play and the Now panel beside them with Transition, Time and Volume in view; from 1200 px the tabs are a rail. Upright frames keep the Now panel over the pads.
- The pads are sized from the room left at every width, so the 16 are in view on a Fire tablet both ways, an iPad both ways, a laptop, an iPhone in Safari and on the Home Screen, and a 360 px phone; a pad's kind no longer sits under its number, and a name takes two lines before it is cut.
- iPhone: More opens over the pads instead of pushing them down; the safe areas are counted once; the panel is pinned to the window's edges instead of 100dvh, and a bar of the place colour paints the status bar's room; the FX popup's message has three lines; the Volume has a mark at 100 of its 130; the node button, the FX slots, FX Settings, the Library's rows and Setup's rows are announced as buttons.
- Found while testing: the place bar lost the status bar's room from its own height (52 px less the inset); it is now 52 px plus the inset.
- Held by `tests/ui/next-wide.js` (new, in `tests/ui/panel-next.test.js`), `tests/ui/next-frame.js`, `tests/ui/next-live.js` and `tests/test_next_panel.py`. Real Safari and the Home Screen app are not run by it: the safe areas are set through the page's variables.
