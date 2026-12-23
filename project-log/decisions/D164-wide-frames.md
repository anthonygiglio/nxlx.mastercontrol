<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D164. The new panel's wide frames, and the fixes found on an iPhone (2026-12-22)

On a Fire tablet on its side (1024 x 600) the new panel was the phone's column in the middle of the screen: the 16 pads about 320 px wide, the kind of a pad under its number, names cut with room to spare and the Now panel scrolled out of view. On a real iPhone 16 Pro the last row of pads was behind the strip in Safari, More pushed the pads down, and as a Home Screen app the header was blurred under the status bar with a band of about 90 pt under the tabs. The frame now has a layout for each kind of device.

Choices made:

- **Landscape from 760 px** (a Fire tablet or an iPad on its side): the column takes the width; the tabs stand beside the strip, as the mock-up has them; Play has the pads on the left and the Now panel beside them on the right, with Transition, Time and Volume always in view under it and no More. Live and FX, the caption and the banks are one line over the pads. The mock-up's second Play page beside the pads was left open: the simpler choice is kept, Live or FX in the place of the pads, with the Now panel beside both.
- **From 1200 px** (a laptop) the tabs are a rail of 88 px on the left and the strip keeps the foot, as the mock-up's laptop.
- **Upright** (a phone, a Fire tablet, an iPad): the Now panel over the pads, the tabs under the strip. From 760 px the Now panel is one band with Transition and Volume in view; under 760 More opens over what is under the Now panel, so no pad moves.
- **The pads are sized from the room left**: Play fills the open screen, and the pads' box gives each of the four rows a quarter of its height, never more than a column's width and never under 56 px (`cqh` and `cqw`; an older browser keeps the pads of 5 by 4). Play has nothing to scroll wherever the 16 fit, and does at a phone on its side, which is short of the room.
- **A pad** has its number and its kind on the top line, each in its own place, and its name at the foot in two lines before it is cut. Under 560 px the caption is "Pads" alone; how to assign is said when an empty pad is tapped.
- **The safe areas** are four variables taken from `env()` and used everywhere, so each is counted once. The panel is pinned to the four edges of the window rather than 100dvh tall (a Home Screen app on an iPhone gives 100dvh without the status bar, which is the band seen under the tabs), the place bar is 52 px plus the status bar's room, and a bar of the place colour is pinned to the top of the window over the status bar's room, as the sibling app did, so iOS shows that colour there and does not blur.
- **Popups** keep a column of 640 px from 760 px, the width of a Setup page; Library and Control keep at most 1120 px in landscape. The FX popup's message keeps three lines, as the node's sentence there is longer than a phone's line.
- **The Volume** goes to the node's `player.volume_max` (130), so 100 sits at three quarters: a mark on the track stands at 100, the file's own level.
- **Buttons are announced as buttons**: `aria-haspopup="dialog"` is gone from the node button, the FX slots, FX Settings and the Library's rows (iOS did not announce them as buttons), and Setup's rows lose the list roles that stood in place of button and link.

Why: the room is run from a Fire tablet on its side and from a phone; the pads are the live controls and must all be in view, large, with their names, on each.

Cost / rules out: real Safari and a real Home Screen app are not run by the browser test: the safe areas are set through the variables, and the 100dvh band and the status bar's blur are fixed by reasoning and the sibling app's fix. A phone on its side scrolls Play. The mock-up's list beside the opened item in the Library and its sticky Setup list are not built.
