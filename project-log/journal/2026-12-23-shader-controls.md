<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-23, Play, Controls in the new panel (D167)

- A third Play page, Controls, beside Live and FX: the playing shader's controls by type (slider, On and Off, menu, colour, a point as X and Y, an event button), each with its knob number, Speed, Colour turn and Brightness first. Values are sent as a control moves, one request at a time and at most ten a second, the last value always sent.
- Save, Save as preset and Reset at the top; Save asks in place before it saves over a preset; the naming row stands in the room of the buttons. A Preset menu applies the shader's presets, and is a Guest's one live control there.
- Audio-reactive on each number row, in a popup over the whole panel: the node's one sound mapping, moved by On on another control.
- Checked against the code: the node clears the preset in use at the first value changed, so the page keeps it; the sound mapping is an Operator's (Owner over remote support), not the Owner's alone; a presenter may change values but not save presets or map the sound. No node change.
- The Controls page is kept out of the size of Play's last row (`contain: size`), so a long list scrolls in that room and the open screen does not.
- Tests: `tests/ui/next-controls.js` (new, in `tests/ui/panel-next.test.js`) against the harness with an uploaded shader of every kind of input: each kind's value on the node, a 1.5 s drag, Save, the question, Save as preset and the limit, Preset, Reset, Audio-reactive on, moved and off, a real Guest, rectangles before and after, 390, 820, 1440 and 1180 wide in the dark, light and night looks. `tests/test_next_panel.py` has the new routes, the third page and the name field.
