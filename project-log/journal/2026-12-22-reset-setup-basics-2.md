<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's Setup: Projectors, Presets, Users and access, Network (D163)

- The four Basics rows that opened the classic panel are pages of the new panel; each ends with one row to its classic page for what is rare there. No route, field or setting is new.
- The phone's back key closes the popup on top, then the page, and then leaves the panel; a classic page opened from the new panel has one way back.
- Lines cut at 360 px are fixed (Schedule, System, a preset's words on Control); the empty band of the pad selector is gone.
- Found while testing: the Setup page's draw of the presets had the same name as Control's and hid it, so Control's presets stayed empty; a question's Keep lost the cursor when its rows were drawn again, so Escape did not reach it; a question in a code slot or a tall row was shorter than the row. All three are fixed and held by the test.
- The new panel's browser checks moved to their own CI job, `panel-next-ui` (`tests/ui/panel-next.test.js`); `panel-ui` keeps the classic panel. Held by `tests/ui/next-setup-basics-2.js` and `tests/test_next_panel.py`.

## 2026-12-22, Setup 2 fixed after review (D163)

- Users and access: leaving the page (the back key, another tab, a classic visit) takes the PIN, the device link and the codes out of its rows at once; nothing secret stays in a page that is not shown, and no row keeps a signature of what it showed.
- A preset plays any of the 16 pads of a bank: `room.py` checks the pad against `settings.PADS_PER_BANK` (it stopped at 12, from before D156), and the classic Room editor lists every pad of a bank. A release from before refuses changes to the room (and an import of it) while a preset names one of pads 13 to 16, as it refuses such a pad at power-up since D156; removing that preset there clears it. Held by `tests/test_room.py` and `tests/test_pads_sixteen.py`.
- The four new pages draw their rows in place: a read that changes nothing shown replaces nothing (each check of a projector had a new time, so its Power button and its Input menu were made again every read), an open menu and a slider being dragged are left alone, and a waiting network change counts down without replacing Confirm.
- Network: only the fields shown are sent; Try's question names the connection and the network and holds the form while it stands; the countdown goes on from the last deadline when reads fail; the real terms (Gateway, DNS servers, Prefix length, DHCP server, Link-local). A colour mode stays "Mode 06": the node knows no names.
- The back key's steps are made to match what is open on load and whenever popups close (a reload with a popup open, two closing at once, a projector removed under its Edit form); Back to the new panel is a step back for a visit from it; preset and group names take 32 characters as the node does; Test keeps the Control chosen and offers the suggestion.
- Users and access: the room screen's rows were one line until the node was read and four after, so on a slow read everything under them moved when it came; the four rows now stand from the first draw, greyed until the read and on a node with no such display. The browser test holds it with a delayed read.
- Setup: before the node's first answer every page was greyed and a tap on one said "This device can watch only.", even for an Owner or an Operator; on a slow first answer a tap straight after loading was refused. Nothing is greyed for a role not yet read now, and a tap made then waits: the page opens, or says why not, when the answer comes. The browser test taps Projectors with the first answer delayed.
