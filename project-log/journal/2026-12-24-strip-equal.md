<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, New panel: the four transport buttons are one width

- Stop, Pause or Play, Fade and Blackout in the strip are now the same width at every screen size. Fade was 1.4 times the others; that rule is gone from mctl/web/next.css.
- Measured in Chromium with the page laid out without its script, at 320 x 568, 375 x 667, 390 x 844, 852 x 393, 820 x 1180 and 1440 x 900: the four widths are equal at each (69 px at 320, 85 at 390, 225.5 at 1440) and no label is cut.
- Not proven: the measure used the fallback font, not Archivo, and only the resting labels (Stop, Pause, Fade out, Blackout). Not looked at on a phone or a tablet.
- Docs: mctl/PANEL.md (the transport strip).
