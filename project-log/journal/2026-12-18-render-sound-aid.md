<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-18, New renderer: the front layer gets its sound back

- Seen on the test node: after a crossfade and a fade to a program (Vibes), the next clip played with no sound, and the 5 s test tone (an audio-only lavfi source) failed with "No video or audio streams selected".
- Cause: render/src/ipc.c took source 1's sound off a layer (aid=no) as a fade's outgoing one, and only a crossfade's incoming layer got it back. A fade to a program makes the layer an earlier crossfade left (aid=no) the front, and a plain loadfile, a step in the list or a crossfade that is a cut (nothing on the screen) loaded into it as it was.
- Fix: one helper, give_sound, does the hand-over the crossfade already did (the other layer's track off, a wait of at most SOUND_WAIT until its output is closed, then aid=auto on the layer that plays). The crossfade, its cut, loadfile, playlist-next and playlist-prev use it. Stop and playlist-shuffle do not. Sources 2 to N are not touched (aid=no, ao=null, D101).
- tests: SoundAfterFadesTest in tests/test_mctl_render.py (alsa/null): a clip loaded after a fade to a program, the test tone after one, a crossfade that is a cut after one, and a crossfade after that. All four fail on origin/master's ipc.c and pass with the fix. Two more after the review: a step in the list after a fade to a program, and a load over a clip that already has its sound. The list test passes even with `plays` off on the list branch: the loadfile that makes the list has already given the front its sound, and no command reaches a silent front with a list in it, so that branch's call is a guard no test can show.
- A refused aid=auto on the front layer is logged now, as a refused aid=no was.
- Not verified: real sound on a node.
