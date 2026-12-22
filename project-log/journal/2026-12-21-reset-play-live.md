<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-21, the new panel's Play screen: the Now panel, banks of 16 pads and the source selector of a pad

- Third piece of the panel reset (build order step 3), on the frame of D155: Play's Live page in `mctl/web/next.html`,
  `next.js` and `next.css`. The classic panel's files are not changed.
- **16 pads a bank (D156).** `settings.PADS_PER_BANK` is 16. A file with 12 a bank is filled up at load by
  `settings.fit_pads`: the 12 keep their places, pads 13 to 16 start empty, the file from before is the `.bak`, and
  the schema stays 14. `POST /api/pads` and `POST /api/play` take every pad the bank has (they took 0 to 11). An
  imported settings file may have 12 pads a bank or 16 (`boxcare.check_pads`).
- **Put back to the release before:** run, not assumed. `tests/test_pads_sixteen.py` reads c998874 from git, starts its
  code on a file with 16 pads a bank, and sees it load, list 16, play and edit pads 1 to 12, answer "no such pad" for
  pad 14, and keep pads 13 to 16 when it saves. It refuses to import a settings file exported after this change.
- **Controllers:** no controller code changed. The MIDI built-in map, a learned Pad action, `bank_pad`, the shipped
  layouts, DMX and a Room scene still name pads 1 to 12 of a bank, so nothing moved. OSC passes the
  pad's number on as before, so `/mctl/pad/1/13` to `16`, which the node refused, now play the fourth row; the OSC
  state and the controllers' lights still know 12 pads. What the later piece for controllers must do is in D156.
- **The classic panel** draws every pad the node sends, so it shows 16 a bank and edits them, with no change to its
  script. Its Startup page lists every pad that holds something, so the autostart takes all 16 now
  (`autostart.validate`); its Room scene menu still lists 12.
- **The status says more (D157):** `mix.transitions` (the names `POST /api/mix` takes) and `player.volume_max` (130).
  The new panel offers only those. No Beat sync: the node has none.
- **The Now panel:** a flat tile with the output's size, the name, Live, Paused or Stopped, the place, a 2 px line,
  and a line kept for "Next". More opens Transition (Cut, Crossfade with its time, the other transitions in a menu,
  Time) and Volume in place.
- **Live:** tap plays (`POST /api/play {pad}`), hold for 450 ms opens the selector: Cancel and Save at the top, Loop,
  Once and Once, hold, Clear pad (asks in place), Clips, Stills, Inputs (NDI sources), Shaders with a preset. One
  `POST /api/pads` at Save. The choices that differ from the mock-up, and why, are D158.
- **Roles**, from the status's `reach` and checked again by the node: Owner and Operator play and assign; a Guest with
  open controls plays (not an NDI or render-cue pad) and assigns none, and has Transition and Volume greyed; a
  watching device is told so. `POST /api/pads` stays an Operator's route; no rule in `policy.py` was touched.
- **Widths:** from 760 px the Now panel is one band without More and the pads grow with the height. The mock-up's
  two-column Play, the tabs beside the strip and the rail are not built.
- **Left out, for later pieces:** Playlist, Auto and FX (each says so); pictures on the pads (the node makes none);
  "Next" (the node does not say it); a render cue's editor; a pad's own label; Play to another source (D101); the
  line the classic pads show when a pad's shader or NDI source was refused; controller layouts for 16.
- **Tests:** `tests/test_pads_sixteen.py` (the fill, old files, the roles, the import, the controllers, the release
  before), `tests/test_next_panel.py` (the page and its routes), `tests/ui/next-live.js` (run by
  `tests/ui/panel.test.js`, and alone), `tests/ui/next-frame.js` (Play is no longer a placeholder). CI's unit job
  fetches c998874 for the rollback test.
- **Three older tests changed with the bank size.** `tests/test_server.py` asked that pad 13 be refused; it asks
  that of pad 17. The rollback tests of D62 and D94 (`tests/test_ndi_pads.py`, `tests/test_render.py`) gave the
  older release's import check the whole file; that check takes 12 pads a bank only, so it is given the first 12,
  which hold the pad those tests are about. That an older release refuses a file of 16 is D156's stated cost, and
  `tests/test_pads_sixteen.py` asserts it.
- **Run on the development machine (WSL, Python 3, mpv, Chromium of Playwright):** the unit suite in CI's four parts,
  side by side: 5,845 tests, about 13 minutes a part, three failures, the three tests above; those modules pass
  whole after the change. `node tests/ui/panel.test.js` passed with both new-panel steps in it, before the
  autostart limit and the three test changes; `tests/ui/next-live.js` and `next-frame.js` were run alone after.
- **Not tested:** on a phone, a tablet, the FireTab launcher or in Safari or Firefox; on a node; over https; with a
  real finger (the holds are mouse presses and made-up pointer events in Chromium); with NDI sources, a render cue or
  a media drive on the node (the harness has none: Inputs was seen only as the node's "switch NDI on" sentence);
  a shader pad's preset menu beyond its being there; the tablet and laptop widths beyond "nothing is cut, nothing
  scrolls" at 820 x 1180 and 1440 x 900; a real controller.
