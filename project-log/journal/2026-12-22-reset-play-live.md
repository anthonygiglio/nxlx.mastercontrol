<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the Live page after review: a held key, the context menu, a save on its way, and backups of 12

- **A held key.** On a real keyboard a held Space or Enter repeats. The hold opened the selector and put the cursor on
  Cancel, and the same key then pressed Cancel (Enter at its first repeat, Space at its release). Repeats start no
  hold, and the selector takes no press of the key that opened it until that key has been let go once.
- **The context menu of a pad** (a right click, the menu key, Shift+F10, a screen reader's command) opens the
  selector without a hold; the browser's menu does not open. The pad's description (`aria-describedby`, a hidden
  sentence in `next.html`) says so for an Operator and an Owner. No new control on the page.
- **A save or a clear on its way:** Cancel is greyed and Escape does nothing until the node answers. A refusal stays
  in the selector's message line with the selector open; a saved pad is drawn from the node's answer at once.
- **The preset row** of Shaders keeps its room on every kind (made invisible, not taken out), so the list stays where
  it is from one kind to another. It moved by 56 px before.
- **New pads or a new role from the poll** are not drawn while a pad is held or its selector is open: they are drawn
  when the hold ends or the selector closes. The cursor stays on the same pad number when the grid is drawn again.
- **Pads that cannot be read** are said on the pads' caption line ("Pads could not be read. Trying again."), which is
  always there and now cut with dots instead of wrapping; they are asked for again at the next poll.
- **A status asked for before a change was sent** is left out: it could put the Transition from before back for one
  poll.
- **Backups (D156):** an export writes 12 pads a bank while pads 13 to 16 are empty in every bank
  (`boxcare.pads_for_export`), so the release before imports a backup from an updated node that uses none of the new
  pads; with one of them in use the banks are written whole and only an updated node imports the file. The manual's
  backup section says so. D156 also said the file of 12 is the backup beside the settings: it is, but only until the
  next save copies the filled file to `settings.json.bak`; the decision text now says that. The code is unchanged there.
- **Tests:** `tests/ui/next-live.js` gained a held key with repeats (Space and Enter, repeats counted), the context
  menu (right click and a dispatched one), a save held on its way, the list's place on the four kinds, new pads during
  a hold and an open selector, the cursor across a redraw, a failed read of the pads, and a status answer held past a
  Transition change. Each was seen to fail with its fix taken out, one at a time, and to pass with it.
  `tests/test_pads_sixteen.py` checks the export of 12 and 16 a bank and that the release before (c998874) imports the
  file of 12; `tests/test_next_panel.py` checks the page's parts.
- **Run on the development machine (WSL, Chromium of Playwright):** `tests.test_pads_sixteen`, `test_settings`,
  `test_next_panel` and `test_boxcare` (119 tests) pass; `tests/ui/next-live.js` and `next-frame.js` pass alone;
  `tests/ui/panel.test.js` passes (21 min).
- **Not tested:** a real keyboard's repeat rate (the repeats are Playwright's), the menu key and Shift+F10 as keys
  (a context menu event is dispatched instead), a screen reader, a touch screen, Safari and Firefox, a node.

The real-install check on the pull request failed on the first run: it compares the settings before and after the conversion from the old names, and this release adds four empty pads to every bank at its first start. The check now leaves the empty pads after the twelfth out of the comparison; everything else in a bank still counts.
