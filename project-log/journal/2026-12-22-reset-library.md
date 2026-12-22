<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's Library: four kinds, Add at the top, an item over the whole panel

- Fourth piece of the panel reset, on the frame of D155: the Library tab in `mctl/web/next.html`, `next.js` and
  `next.css`. The classic panel's files are not changed. No route, field or setting was added; `policy.py` is unchanged.
- **The list:** where the files are (this node or its media drive, the free space, the largest file), the kinds Clips,
  Stills, Inputs and Shaders, Add and Refresh, a line kept for what Add says, then the rows. A row says the name, the
  type and size (or a shader's load and presets, an input's sender), and Live for what plays.
- **An item** opens over the whole panel from the top: Close, Play now (a capture device with its picture size), Add to a
  pad (bank and pad from menus), Rename and Delete, then what the node says of it (`POST /api/media/info` for a clip or
  a still, the shader's own text, the pads that hold it). Rename and Delete's question stand in one place; the question
  waits 20 seconds.
- **Add:** clips and stills by `POST /api/media/upload`, one after another with the progress on the kept line; shaders by
  `POST /api/shaders {action: upload}`. Not on Inputs.
- **Roles** as the node has them: Owner and Operator everything; a Guest plays clips, stills and shaders and nothing else;
  a watching device reads. An Operator gets Add and Delete of added shaders, as the server allows (D159).
- **Widths:** from 760 px the kinds and the buttons share a line. The popup fills the panel at every width.
- **Left out** (D159): energy, Play next, playlists, pictures of the items, USB drives, Play the whole folder, the
  slideshow, logos laid over the picture, saved streams, replacing a file, renaming a shader.
- **Tests:** `tests/test_next_panel.py` (the parts and their order, the menus, the one text field, the routes the script
  names, the upload's types), `tests/ui/next-library.js` (run by `tests/ui/panel.test.js` and alone), and
  `tests/ui/next-frame.js` (the Library is no longer a placeholder). The browser test deletes only a file it added to the
  harness's temporary media folder; the refused delete is answered by the test itself.
- **Run on the development machine (WSL, Chromium of Playwright):** `tests.test_next_panel` passes;
  `tests/ui/next-library.js`, `next-frame.js` and `next-live.js` pass alone. `next-library.js` was seen to fail with the
  pad row hidden while a name is typed (the name row then moved), and to pass without that. The whole of
  `tests/ui/panel.test.js` passes (exit 0) after two fixes to the test: it now plays tunnel first, as other parts of
  the suite leave a clip playing, and it takes Stills either empty or holding the stills other parts put there.
- **Not tested:** a media drive, stills, NDI sources and a capture device on the node (the harness has none: Inputs was seen
  only with the node's sentence, and stills only as rows of the list in the full suite, never opened or played); a shader upload and delete; a real upload of a large file;
  a phone, a tablet, Safari, Firefox, a screen reader; a node.
