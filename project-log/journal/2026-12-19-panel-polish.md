<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-19, Panel: page names said once, one "No answer", a plain empty stage

- Seen on a phone (Moto, portrait, Signal look): Health said "Health" three times (the bar's crumb, the page title, the card's heading), and Projectors did the same. A projector that does not answer said "No answer" twice: the chip on its name and the status line under it. The Shaders stage showed "No shader on screen" in the display type of a shader's name (30 to 48 px).
- Fix: a Setup page leaves out a card heading that is only its own name again (class samename); the card keeps its heading on any other page. In the Signal look the status line of a projector that does not answer is hidden, since the chip says it and the problem line says why. With nothing playing, the stage's line gets class noshader: 18 px, muted, not upper case, in every look and width.
- tests: tests/ui/panel.test.js checks the Health card's heading is not shown on the Health page and that the empty stage has class noshader. The test that holds a press on the Health card presses the card's edge now, as its heading is gone there.
- Not changed: the bar's crumb under SETUP, which says where you are on every page.
