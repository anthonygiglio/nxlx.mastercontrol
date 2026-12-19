<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-19, A delete question waits 20 seconds, and says when it deleted nothing

- On a phone the delete question in Library looked as if it vanished. Tried again on the Moto: it stayed until the 8 s every in-place question waits, then closed. Nothing redraws it away; the earlier test was slower than 8 s between taps.
- Change: confirmRow gives a question whose yes button starts with Delete or Remove 20 s (DELETE_WAIT) instead of 8: the Library, graphics files, shader files, effects, presets, sets, themes, mappings, projectors and the rest. When it closes by itself it acts as Keep (nothing is deleted, as before) and a line under the row says "Nothing was deleted (or removed): the question closed after 20 seconds." for 8 s. Other questions keep 8 s and close silently.
- From the review: a second question used to clear the first one's timer and leave the first open with no timeout, its Delete still working minutes later. Now a new question answers the open one No first. A question a redraw took away says nothing when its time is up.
- Not covered: the mapping's own Delete button (#mapdelete) asks nothing; the factory reset keeps its own question.
- tests: tests/ui/panel.test.js leaves a Library delete question alone: it is still open after 10 s, closes by 25 s, the message says nothing was deleted, and the clip is still listed.
- docs: docs/MANUAL.md and mctl/PANEL.md say so.
