<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, Stop leaves the FX on (D165)

- Stop no longer takes the FX off: `Player.clear` for a Stop leaves slot 1's effect and source 1's chain, and the Stop route no longer sweeps the effect's text. Vibes stopping and a restart of the player still clear them; factory reset takes them off itself.
- The clearing was on the node, on purpose (D74, D106 step b), not in the panel: the new panel sends only `POST /api/control {action: stop}`.
- Tests: `test_stop_leaves_it_on_as_it_is_and_the_next_clip_has_it` (new, fails before the change); `ChainApiTest` and the Strobe's native test changed to a chain kept through Stop; the real-mpv test in `tests/test_effects_gpu.py` now has the effect through Stop, the player idle, and the next clip inverted; `tests/ui/next-fx.js` holds Stop in the new panel and sees slot 1 keep its FX, Mix and values, no FX request sent, and the next clip with the same FX. Tests that held the old rule were changed: in `tests/test_effects.py` the 8-bit buffers, the layers, the queue and the pair over a shader; two in `tests/test_pads_and_effects.py`; the classic Effects card's rule line in `tests/ui/panel.test.js`.
