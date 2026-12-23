<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-23, pictures of clips and stills on the new panel's pads (D166)

- The node makes a small picture of each clip and still with mpv (`mctl/thumbs.py`): one at a time, at the lowest priority, never during a transition, cached in the state folder and keyed by the file, so a replaced file gets a new one. `GET /api/media/thumb` serves it to whoever lists the library; `GET /api/pads` and `GET /api/media` name the ones that are made.
- The new panel shows it on each pad that holds a clip or a still, under the pad's words on flat bands, with the live outline over it; a late or missing picture moves nothing. The Library's rows and the pad's source selector have it too.
- Folded in: the Volume's thumb is 20 by 20 px in the area's colour in every engine, and More on an upright tablet covers the first row of pads whole.
- Found while testing: when the node could not be reached, a pads' read failing just after the status's could put "Pads could not be read" over "No connection to the node", so `tests/ui/next-frame.js` failed now and then; the pads' line is no longer said while the node is away.
- Held by `tests/test_thumbs.py` (the cache, the queue, failures, replacement, deletion, the route's roles and path safety, real mpv on generated media) and `tests/ui/next-thumbs.js` (new, in `tests/ui/panel-next.test.js`). Not run on a Pi: the cost was measured on the HP laptop under WSL.
