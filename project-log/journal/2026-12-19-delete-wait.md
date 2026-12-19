<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-19, A delete question waits 20 seconds, and says when it deleted nothing

- On a phone the delete question in Library looked as if it vanished. Tried again on the Moto: it stayed until the 8 s every in-place question waits, then closed. Nothing redraws it away; the earlier test was slower than 8 s between taps.
- Change: confirmRow gives a question whose yes button is Delete 20 s (DELETE_WAIT) instead of 8. When it closes by itself it acts as Keep (nothing is deleted, as before) and the message line says "Nothing was deleted: the question closed after 20 seconds." This covers the Library, graphics files, effect and shader presets and shader sets. Other questions keep 8 s and close silently.
- tests: tests/ui/panel.test.js leaves a Library delete question alone: it is still open after 10 s, closes by 25 s, the message says nothing was deleted, and the clip is still listed.
- docs: docs/MANUAL.md and mctl/PANEL.md say so.
