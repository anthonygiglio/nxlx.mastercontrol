<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-23, Setup's Advanced pages in the new panel, first half (D169)

- Output and effects, Audio and tempo, and Shaders and Auto are pages of the new panel's Setup, in place of their Classic rows. No node change: every route was there.
- Output and effects: the picture (Opacity, Size, Position X and Y, Flip left-right, Flip upside down, Rotate, Test pattern, Reset picture asked first), FX files added and removed (Remove asked first), and the Owner's output: the connector with Use, the AV output asked first with its costs, and its TV standard, whose room is kept while it does not apply.
- Audio and tempo: the sound output, Test sound Left, Both and Right (asked first while something plays), Listening with the source, capture device, input, gain trim and what is sent shown only while on, the level, Tap and Ableton Link, each with the node's own rules for the Operator and for remote support.
- Shaders and Auto: Add a shader file at the top, Skip heavy ones, Vary each round, Each shader stays, and the flash limit (the Owner's here; off asked first with the epilepsy warning).
- Left for the second change: Mapping and graphics, Inputs, Controllers, Other nodes, This node (still Classic rows).
- Tests: tests/ui/next-setup-advanced.js (new, in tests/ui/panel-next.test.js): what each control sends, the questions in place, no move on a state change (rectangles before and after), the Owner, remote support as the Owner and as an Operator, an Operator and a Guest, and no cut name or button at 320, 568, 820 and 1440 px. The harness has no player, sound card or Pi output, so the picture, the output, the sound outputs, the tone, the pattern and an FX file are answered by faked routes; listening, Tap and the shader settings are the node's own. tests/test_next_panel.py, tests/ui/next-setup-basics.js have the new rows and routes.
