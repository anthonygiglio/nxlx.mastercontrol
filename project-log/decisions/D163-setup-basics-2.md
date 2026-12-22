<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D163. The new panel's Setup: Projectors, Presets, Users and access and Network built, the back key, and its own CI job (2026-12-22)

The four Basics rows that opened the classic panel (D162) are pages of the new panel, in the pattern of Startup, Schedule, Updates and System. Every call is one the classic panel makes; no route, field or setting was added, and `policy.py` and `support.py` are unchanged.

Choices made:

- **Projectors** has Add at the top, All on and All off, and a row per projector that opens its controls in a popup (Power, Mute, Freeze, the input from the projector's own list, Picture and sound, Ask it again, Epson picture settings) and the Owner's set-up (Test, Name the inputs, Edit, Remove). The password is never shown or put back in the form; a stored one is kept or removed.
- **Presets** has New preset and New group at the top. A group row's Power set to Switch off clears and hides its Source, Picture and Sound, which keep their room; what the node does shows only its own options.
- **Users and access** has the two codes at the top, each in a slot that keeps its room (also while its question stands there), the display, the devices, a device link, the PIN (12 seconds, as the classic panel), the guest controls and controller mode. An Operator makes guest codes only, as `/api/access/code` allows.
- **Network** keeps the node's revert as it is: Try asks first, the change waits for Confirm and goes back by itself, the page reads it every second while it waits, and Confirm is refused through remote support as the node refuses it. The action row is at the top; the fields of the chosen mode keep the room of the most that connection can show (4 for a cable, 10 for a Wi-Fi), so a change of mode moves nothing, scrolled or not. Choosing the other connection changes that room: it is the one choice on the page that does.
- **Each new page ends with one row to its classic page**, for what is rare there: switching the feature on or off, a preset's MIDI control, recovery codes, the access sheet, logging out an Owner device. A classic page opened from the new panel has one line at its top with Back to the new panel, for that visit only.
- **The back key** closes the popup on top, then the page, back to the Setup list, and only then leaves the panel: each is a step of the tab's history, kept with the address as it is, so `/#classic` links and a reload are as before.
- **The role line** under a page's title is shown only when the role has less than the Owner; the preview note stands on the Setup list only.
- **Lines cut at 360 px** are shortened (Schedule's time line, System's restart and power lines) or given two lines (a preset's words on Control); the pad selector's preset of Shaders stands in the row of a clip's ending, which takes away the empty band; the FX popup's message line has less space round it.
- **CI**: the new panel's browser checks run in their own job, `panel-next-ui`, from `tests/ui/panel-next.test.js` with a harness of its own; `panel-ui` keeps the classic panel's test. No job name changed.

Why: the room is set up from the new panel without leaving it, with the node's own words and only what the node takes from that device; and one job had come near its time limit with both panels in it.

Cost / rules out: not built, as the node has none of them: finding projectors on the network, renaming a device, a PIN for a factory reset. Projector volume up and down are not offered (nor in the classic panel). The two browser jobs each start a harness and a browser, which costs a few minutes of runner time.
