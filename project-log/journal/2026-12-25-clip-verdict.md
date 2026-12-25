<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-25, A clip's verdict at upload (J-209 step 1, D180)

- New `mctl/clipcheck.py`: one worker that looks at an uploaded clip once it is stored, waits 2 s at most for the upload's answer, and pauses for transitions as the thumbnails do. New `probe.probe_low` (the probe at nice 19 and SCHED_IDLE, one decoding thread, killed by its own process group on a deadline or a transition) and `probe.verdict` (fine, note, heavy, unreadable, from `probe.advice`).
- `Api.upload` answers `uploaded: {name, size, kind[, verdict, notes, info]}` beside `name` and `size`; the USB copy's progress answer carries it in `result`. `GET /api/media` gains `limits` (the size limit and the lists of types). `server.build` makes the check and stops it on the way out; the browser harness stops it too.
- New panel: the Library's Add says each file's result as the shader upload does (D177), and the note before anything is chosen for Clips and for Stills. Several files now say "refused" for a file the node did not take, as shaders do.
- Tests: `tests/test_clip_verdict.py` (a fine, a heavy and an odd-rate clip, an unreadable one kept, a slow look answering pending within the bound, a busy node, never before the file is named, stills and sounds, a fault of the check, USB import, the probe's bounds against a stand-in mpv and the real one); `tests/ui/next-clip-verdict.js` in the new panel's browser suite at 390 and 1440. Exact answers in `test_server` and `test_mediadrive` updated; the Library's and the shader upload's browser checks follow the new lines.
- Not run on a node: how long the look takes at the lowest priority on a Pi, and whether it shows in playback.
