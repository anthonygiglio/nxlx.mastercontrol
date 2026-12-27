<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-26, pasted shader code: the node's side (D183)

- `mctl/shaderpaste.py` (`classify`, `convert`), the action `paste` of `POST /api/shaders`, and `licence`, `licence_text` and `source_url` on each shader of `GET /api/shaders`. No page uses it yet: the box in the Library is the next pull request.
- Tests: `tests/test_shaderpaste.py` with samples written for it; `PasteTest` in `tests/test_native_shaders.py` draws them with the real mctl-render (the right way up, opaque with an alpha of 0, every mapped name taken) and compares the program's picture with libmpv's of the same paste; `test_pasted_code_draws` in `tests/test_shaders_gpu.py` does it on classic mpv, on OpenGL ES and desktop OpenGL, in CI.
- Found while writing them: the check refuses `#define time iTime` and classic mpv owns `random` and `frame`, all common in Shadertoy code, so the conversion renames such names.
- Left out: licence words found in the code to fill in the form, the mouse as a control, the reserved words of GLSL ES 3.00 as names in ISF code (D177's next correction), the same action for effects.
- Not proven: code copied from either site was not tried, nor a paste on a node; the desktop OpenGL run of `test_pasted_code_draws` had not been run when this was written (no virtual display on the PC used).
