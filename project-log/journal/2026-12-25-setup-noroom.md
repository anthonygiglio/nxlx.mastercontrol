<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-25, Setup keeps no room for options a choice does not have (D182)

- In Setup a choice now shows and hides its own options directly under it, and what is under them moves up; no empty room is kept. Reserved room stays only for message lines (the lines under buttons and of uploads). Play, Library and Control are not changed.
- Every place that kept room for options, as measured at 390 x 844 on master (before) and on this branch (after):
  - Startup, `#nxstopts` with Nothing (or any mode with no options): a 188 px empty box, Try it now 204 px under At startup; now out of the layout.
  - Network, `#nxnetopts`: 188 px kept on a cable, 478 on a Wi-Fi, whatever the mode had; now as tall as the mode's fields, and out of the layout when it has none (Automatic, Link-local, Wi-Fi off). Goes back moved from beside Mode to under the fields, so the fields stand directly under Mode.
  - Schedule popup, `#nxscopts`: 44 px for an action with no options; now out of the layout.
  - Preset popup, `#nxpsboxopts`: 92 px for a Does with no options; now out of the layout. A group's Source, Picture and Sound under Power Switch off: 140 px kept; now hidden.
  - Add a projector, the stored-password row: about 44 px kept; now hidden unless a password is stored.
  - Output, TV standard (`oc-norm`): 101 px kept; now hidden when it does not apply. The same row on This node: 101 px; now hidden.
  - Inputs, Sound from (`in-soundfrom`) 101 px and Delay (`in-delay`) 57 px; now hidden when they do not apply.
  - Controllers, the pad row (`mi-pad`) 101 px and the bank menu's width; now hidden unless the action is a pad.
  - Audio, Source, Device, Channel and Gain 101 px each, the two OSC rows 59 px each, Level 56 px; now hidden when listening is off or they do not apply.
  - This node, the keep row (`nd-keep`) 73 px while nothing waits; now hidden until a mode waits. Renderer detail, Sources and Final picture 101 px each on the classic renderer; now hidden.
- Kept as they were, as message or result lines: the lines under buttons and of uploads, the network note, the two-line state lines, the fingerprint of an asked node, the access code slots and the device link row, and the QR beside a code's text.
- `mctl/web/next.css`: `.nx-opts` lost its min-height and the `.nx-opts1/2/3` and `.nx-optswifi` sizes; the visibility rules for `.nx-row.nx-off`, `.nx-sl.nx-off` and `select.nx-off` are gone. `mctl/web/next.js`: `optsFit` takes an options box out of the layout when nothing in it is shown; rows that do not apply use `hidden`. `drawSetup` keeps the control that has the focus where it is in the window when a draw shows or hides rows above it: without it, Chromium moved the Audio page's Tap 477 px up when a read turned sound off above it (scroll anchoring did not hold it).
- Tests: the new `tests/ui/next-setup-gaps.js` (with `tests/ui/gaps.js`) walks every Setup page at 390 x 844 and again at 852 x 393, 820 x 1180 and 1440 x 900, and the Schedule, projector and preset popups, and fails on a box taller than the normal spacing that shows nothing; run against master's files it flags the boxes above. It also checks that a read hiding rows above the focused control leaves that control in place. The no-shift checks of `next-setup-basics.js`, `next-setup-basics-2.js`, `next-setup-advanced.js` and `next-setup-advanced-2.js` now hold what is above the changed control and the message lines, and check that a choice's options stand directly under it (12 px at most) and that a choice with none leaves no gap. `tests/test_next_panel.py` checks that no `.nx-opts` size keeps a min-height.
- Not proven: Safari and iOS (the focus guard does not depend on scroll anchoring, but it ran on Chromium only), what a screen reader says (the parts were `hidden` or `visibility: hidden` before, both left out of the accessibility tree, so it should be the same), and a real node.
