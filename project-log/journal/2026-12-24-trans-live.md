<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, Live sources from stopped come up from black (D173 addendum)

- Decision: a stream, the capture input or an NDI source started from stopped with a timed Transition comes up from black, as a clip does; over a picture it is still cut to (D173 addendum).
- Change: `play_stream`, `play_capture` and `play_ndi` ask `_black_start`, darken with `_darken` and hand the rise to `_live_rise`, which waits for the first frame (at most 10 s) on its own thread before the labelled rise. A failed or refused start calls `_level_back`.
- `_screen_empty` reads `mctl-sources` directly: `Player.sources_state()` stood in a Source 1 row when that property failed, which read as "nothing on Source 2". Other callers of `sources_state` are unchanged.
- Tests added: live sources from stopped (stream, capture), the wait for the first frame, no frame at all, a level wish while waiting, a failed start, over a picture, Cut; the failed `mctl-sources` case; a newer level wish during a slow load from stopped (Blackout, Opacity, Stop, Fade out); Stop and Blackout during the rise; two quick taps; a list and a shader over the rise; a start after the rise; a list with a Fade in running.
- NDI tests (with the real helper service and the fake library): from stopped it rises from black; a source that sends no picture leaves the level alone; a load that fails after the level went to 0 gives it back.
- Not proven: nothing was run on a node, so the first-frame signals (time-pos, seeking) are not checked on the renderer reading a pipe or a stream.
