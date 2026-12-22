<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's Control screen: what needs attention, presets, projectors

- Sixth piece of the panel reset, on the frame of D155: Control in `mctl/web/next.html`, `next.js` and `next.css`
  (D161). Its "comes later" note and link to the classic panel are gone. The classic panel's files are not changed. No
  route, field or setting was added; `policy.py` is unchanged.
- **Needs attention:** the node's health sentences, as the classic Now card has them, and projectors not answering,
  with Try again for an Operator and an Owner.
- **Presets:** the Room's scenes, applied on a tap, the last one pressed, each saying what it does.
- **Projectors:** a row each with its state, a chip and On and Off; All on and All off with the projectors' results;
  All off asks in place.
- **Roles:** a Guest applies presets and switches projectors, confirms a switch-off with the node's token, has no Try
  again and no stream, NDI or render presets; a watching device reads; remote support switches nothing off (D99).
- **Tests:** `tests/ui/next-control.js` (run by `tests/ui/panel.test.js` and alone) on the harness's fake PJLink
  projectors: each On and Off, a preset, All on, All off with its question, a double tap, the guard and the 20-second
  timeout, a refusal that stays, a projector that does not answer, remote support (faked), an Operator and a real Guest
  with its confirm token and the lock, no layout shift by bounding boxes, 390, 820 and 1440. `tests/test_next_panel.py`
  (Control's structure, the routes asked), `tests/ui/next-frame.js` (Control is built). Each important behaviour was
  taken out once and the browser test failed each time.
- **Not tested:** real projectors, a real phone's touch, a real remote support session (faked in the page), the
  Room's job running for a long time.
