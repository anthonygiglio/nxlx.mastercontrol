<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, From stopped, Crossfade brings the pad up from black (D173)

- Report: with Crossfade chosen on Play, a pad started from stopped (nothing playing, black) came up at once; a shader pad (A8) among those tried.
- Cause: `Api._play_one` only looked for a transition when something was on the screen; with nothing there it loaded the clip at full level (`playing` and the still's own "nothing loaded" check, D71). On the New renderer the panel asked for a crossfade and the renderer cut (`fades-from-nothing`). `Api._shader_fade` gave None for an empty screen and `Engine.show` set the level at once. `_start_list` always set the level at once. A Dip from stopped already came up from black (half its duration), which is why only the timed transitions popped in.
- Fix: one question, `Api._black_start` (with `_screen_empty`), asked by every Source 1 start before it loads; the level is put to 0 before the load and ramped up over the Mix duration after it, by the level's one rule (D173). Live inputs, Source 2 and up, Cut and Dip are unchanged.
- Routes: clip and clip pad, the Library's Play, Play after Stop (replay), autostart, the schedule, MIDI, OSC, DMX and Room scenes, and the classic panel's pads all pass through `Api.play`; shader pads and the Shaders page through `Engine.show`; playlists, slideshows, presets and USB drives through `_start_list`.
- The Mix card's note on a node that cuts into a shader now says it cuts over a picture and fades in from stopped.
- Tests: tests/test_transitions.py (Crossfade: from stopped with the player down and with it idle, wipes and slides, Cut and Dip, Blackout, a list, a failed load; over a playing clip unchanged; LayeredCrossfade: the New renderer after Stop) and tests/test_shader_pads.py (Tapped: a shader pad and the Shaders page from stopped, Cut, a GPU refusal, over a clip). Seven of them fail without the fix.
- Not proven: nothing was run on a node. Whether a first frame can be drawn at the old level before the level of 0 lands is not known on hardware (the level is written before the load, so it should not).
