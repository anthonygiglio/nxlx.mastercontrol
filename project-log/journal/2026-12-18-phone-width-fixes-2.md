<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-18, Phone width fixes, second batch

- More faults found on a Moto g play (411 px portrait, 889 by 363 sideways), fixed in mctl/web/app.css and mctl/web/app.js for the default look and for Signal.
- Setup pages: the big title and its Off/On switch stay on one row from 360 to 480 px wide (a long title goes on to a second line and is a step smaller, 22 px, in Signal; the switch is still 44 px tall). Wider screens are unchanged.
- Shape > Picture: the four sliders had no space between them (the screen's grid was a plain block below 900 px); `.grid2` is now one column with the same 12 px gap the Setup pages use.
- Setup > At power-up: the option and its help text say "media drive" (J-183 renamed the clip stick); the status line that says what plays at power-up and the row in AUTOSTART.md use it too. The Updates page and the other lines about a USB stick are not changed.
- Setup > Screen output: the first Mode option is "Automatic (recommended)", short enough for 360 px; what Automatic picks is in the note under the choice ("here it picks 1920 x 1080 at 60 Hz").
- Setup > Projectors: a projector's line (and the Test result) does not repeat the maker when the model already starts with it, whatever the case ("EPSON X27", not "EPSON EPSON X27").
- Play > Library sideways: the Refresh button still has a row of its own; putting it on the first heading's row needs a new place for it in the page, which is not a small change, so it is left.
- tests: panel.test.js measures the title and switch on one row (360, 411 and 820 px, ten pages, both looks), the slider spacing, the Mode option shown whole (360 and 411 px, both looks) and the projector line with a maker repeated by the model.
- Not verified: how it looks on the real phone.
