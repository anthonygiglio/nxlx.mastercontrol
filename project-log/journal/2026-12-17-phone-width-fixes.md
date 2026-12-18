<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-17, Phone width and landscape fixes

- Four layout faults found on a Moto g play (411 px portrait, about 889 by 363 sideways) are fixed in mctl/web/app.css, at every width.
- Play > Pads, Play to: the label stays on one line, the choice takes the row and shows its whole value, the help goes under them when it does not fit beside them.
- Pad tiles: a name breaks between words; a single long word is hyphenated (hyphens: auto, lang is en) and the tile text is 12 px under 480 px wide. overflow-wrap: anywhere is replaced by break-word in both looks; in the Signal look the tile text is 11 px under 481 px wide so a twelve-letter name stays on one line at 360 px.
- Shape > Effect, the work filter: four equal columns on one row at every width. The other segmented controls were looked at too; none wrap a word onto a row of its own (the Pad kind and Motion controls wrap whole buttons by design).
- Short landscape (under 480 px high, 600 px or more wide, the rail layout): the title bar is one line (the job line sits beside the name, cut with dots), the rail is two buttons wide (three rows, 44 px each) so all five fit with or without More open, the strip loses spare padding and an open More is at most 34% of the window high (it scrolls inside). Blackout stays 56 px. Taller windows are unchanged.
- tests: panel.test.js checks Play to, the pad text rules and the filter at 360 to 1440 px; sweep.js has the 889 by 363 window and a check that every rail button is on screen in a short window.
- Not verified: how it looks on the real phone.
