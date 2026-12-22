<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's Setup: Projectors, Presets, Users and access, Network (D163)

- The four Basics rows that opened the classic panel are pages of the new panel; each ends with one row to its classic page for what is rare there. No route, field or setting is new.
- The phone's back key closes the popup on top, then the page, and then leaves the panel; a classic page opened from the new panel has one way back.
- Lines cut at 360 px are fixed (Schedule, System, a preset's words on Control); the empty band of the pad selector is gone.
- Found while testing: the Setup page's draw of the presets had the same name as Control's and hid it, so Control's presets stayed empty; a question's Keep lost the cursor when its rows were drawn again, so Escape did not reach it; a question in a code slot or a tall row was shorter than the row. All three are fixed and held by the test.
- The new panel's browser checks moved to their own CI job, `panel-next-ui` (`tests/ui/panel-next.test.js`); `panel-ui` keeps the classic panel. Held by `tests/ui/next-setup-basics-2.js` and `tests/test_next_panel.py`.
