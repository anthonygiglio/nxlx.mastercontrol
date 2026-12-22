<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-21, the new panel's frame, as a preview beside the classic panel

- First code piece of the panel reset (build order step 2): a second page of the node, `mctl/web/next.html` with
  `next.js` and `next.css`, beside the classic panel, which stays the default and is unchanged apart from one card.
- The frame: the place bar (the screen's name in the area's colour, and the node button with the node's name and OK
  or CHECK), one status line of a fixed height, four tabs in the order Play, Library, Control, Setup with Play open
  first, and the transport strip over the tabs: Stop (hold), Pause or Play, Fade out or Fade in (2 s), Blackout (hold).
- The strip uses the calls the classic strip uses: `POST /api/control` with `stop` and `pause`, `POST /api/fade`
  with 2 seconds (the node decides out or in, D75) and `POST /api/blackout`. Nothing was added to the node's API.
  A hold is 450 ms; a tap says "Hold Stop to stop." in the status line. Space or Enter is held the same way.
- The node button opens the Nodes list over the whole panel from the top. One node at a time: the node the panel is
  connected to, with why it says CHECK, then the nodes it found (`GET /api/nodes`). Another node opens as the
  classic list opens it: in a new tab over https, signed in where this node trusts it (D132), with its own PIN
  otherwise. No groups and no All nodes.
- Play, Library and Control each say that the screen comes later and link to the classic panel. Setup holds the
  Classic panel row.
- The switch (D155): the classic Setup index has a card "New panel (preview)". The choice is kept in this browser
  only (`localStorage`, `mctl.panel`). While it is kept the node's address opens the new panel; a node whose release
  has no such page opens the classic one. "Classic panel" is a link to `/#classic`, which forgets the choice, so the
  way back works without the new panel's script.
- `mctl/server.py`: `next.html` gets the look in use written into it, as `index.html` does. No new route.
- Colours come from the theme tokens only; a test holds the style sheet to that. Play takes the clips colour,
  Library the mix colour, Control the room colour and Setup the system colour where a look has one per area.
- The widths: the column is 480 wide at most under 600, 720 from 600 and 960 from 1200, asked of the panel with
  container queries as the classic panel does. The 820 and 1440 layouts are a first fit, not a finished design.
- Left out on purpose, for later pieces: the screens themselves, the theme changing without a reload, the service
  worker's registration (the classic page does it), the discovery switch in the Nodes list.
- Differs from the mock-up: Blackout keeps its word and says ON under it while it is on, because "Blackout is on"
  does not fit a quarter of a phone's width and a longer word would change the button; the hold is 450 ms, not 600.
- Tests: `tests/test_next_panel.py` (the files and how they are served) and `tests/ui/next-frame.js` (the browser
  checks, run by `tests/ui/panel.test.js` and runnable alone).
- Not tested: on a phone, a tablet or the FireTab launcher, in Safari, on a node, over https, with a Guest device, or with a real second
  node (the list of other nodes and the refusals are tested with stand-in answers; opening a trusted node signed in
  is the classic code moved over and has no browser test here).
- Review: a first status that is refused (not 401) is said in the status line; the line is cleared when the node is
  back, whatever it said about the lost connection; the node button drops OK or CHECK while the node cannot be
  reached; Pause says what the node answered (`paused`), not what the button showed; a hold looks at the button
  again before it acts; one status request at a time; the classic panel gives its question for the new page 2.5
  seconds. D155 now says plainly that a tab already on the new page of a node put back to an older release gets
  "not found" on a reload. Browser checks for each, and for a hold the browser cancels.
