<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-25, the new panel on a Pi 3 (D179)

- The new panel now opens on every node, a Pi 3 too, and leaves out what the node has not got. It keys on the status's new `modules` (`on`, `none`) and on `status.renderer`, never on the board's name. The classic Setup card on a Pi 3 no longer says it is not made for one; the fallback to the classic panel where `/next.html` is missing stays.
- On a node without shaders Play has Live only and its switch is not shown; the pads stand where they stand on a standard node at 390 x 844, 852 x 393, 820 x 1180 and 1440 x 900 (held by the test). The Library, the pad's selector, Startup, Schedule, Setup, Output and effects, Audio and tempo and Controllers leave shader things out; Inputs and Mapping and graphics say "Not available on this node" for NDI and projection mapping and keep the rest.
- A pad carried from another node that holds a shader is greyed and says why on a tap; it is never sent.
- On classic mpv FX has one slot as no fault and the chain is not asked for; This node says why New cannot run (`GET /api/renderer` `new_why`) once, in plain words.
- Thumbnails stay off on a Pi 3. The old comment said it was because a Pi 3 stays on the classic panel; the reason now is that their cost there is not measured (x86 peaks of 87 to 193 MB, a Pi 3 with 1 GB shared with its graphics chip). `NXLX_THUMBNAILS=on` turns them on there for measuring.
- The status poll stays at one a second: the classic panel already asks that often, and the server is threaded. Nothing was measured on a Pi 3.
- Tests: `tests/ui/next-lean.js` runs its own harness told it is a Pi 3 (`NXLX_HARNESS_BOARD=pi3`, new in `tests/ui/harness.py`): it walks Play, the pad's selector, the Library, Control and every Setup page, collects every request, and asserts none goes to a route of a module the node has not got and no console error; it also checks a standard node (a Pi 4) on the classic renderer: one FX slot, everything else offered. `next-default.js` now expects a Pi 3 on the new panel; `next-fx.js` says the New renderer draws where it fakes the chain. Python tests for `Registry.brief`, the status's `modules`, `new_why` and `thumbs.made_here`.
- After review: a fallback to classic at run time (mctl-render ending twice in a row, and the like) is marked as a fault on This node again, as before D179; only the node's own reason, `why` equal to `new_why`, reads as plain words. `Registry.enabled` is now False for a module carried on from another node's settings where the board does not run it, as `brief()` already said, so the shader engine refuses on a Pi 3 whatever the file says; the stored value is kept. Until the first status the parts that hang on the modules keep their room and are not shown, and the modules the node said last are kept in `sessionStorage` for its next load. Schedule says a carried Vibes entry does nothing here, as Startup does. "Output and effects" is titled "Output" where there are no effects. The Pads caption takes the switch's place where there is none, at the pads' edge, on every width. Thumbnails are off by default on pi-other and arm-other too, with the same opt-in.
- No Pi 3 was to hand. Everything about a real Pi 3 is not proven: how fast its server answers the new panel's polls, what thumbnails cost there, and how classic mpv behaves under the new panel's calls.

Checklist for a real Pi 3:

1. With no stored choice, `/` and a Home Screen app open `/next.html`; with "Classic panel" chosen, the classic panel stays.
2. Play shows Live only and no FX or Controls switch; the pads are not clipped, on a phone and a tablet.
3. Walk every tab and Setup page with the browser's network log open: no `/api/shaders`, `/api/effects`, `/api/strobe`, `/api/ndi` or `/api/mapper` requests, and no console errors.
4. Time `GET /api/status` on the Pi 3 with one, then three panels open, while a 720p clip plays; note the CPU and dropped frames.
5. Classic mpv under the new panel: play, stop, pause, crossfade and Cut from the pads and the strip; check the transitions and the volume.
6. This node shows the OpenGL ES 3 reason once, not as a fault; New cannot be chosen.
7. Inputs lists a plugged-in capture device; Mapping and graphics shows the masks and the graphics.
8. A settings file from a Pi 4 with shader and NDI pads, Shaders on and a Vibes entry: the pads are greyed and say why on a tap, Shaders stays off, and the Vibes entry says it does nothing here.
9. Thumbnails: set `NXLX_THUMBNAILS=on`, restart, play a clip, then list a library of 1080p and 4K files; record the peak memory (the thumbnail mpv and the player), any OOM kill and the dropped frames.
