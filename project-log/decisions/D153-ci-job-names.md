<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D153. CI job names change with an alias for the old ones for one release (2026-12-14)

The rename (D135) gives three jobs new names. The ruleset "Protect master" requires only two of them by name, and only the Owner can edit it:

| Old name (required today) | New name |
| --- | --- |
| pvj-render (Ubuntu) | mctl-render (Ubuntu) |
| pvj-render (Debian 13, the Pi's mpv) | mctl-render (Debian 13, the Pi's mpv) |

The jobs pvj-link (now nxlx-link) and pvj-raster (now nxlx-raster) are not required, so their rename needs nothing in the ruleset; they could be made required later if wanted. The workflow file and its name changed too (pvj.yml to nxlx.yml, "nxlx platform layer"); a check is named by its job, so that needs nothing either.

What was decided: nxlx.yml keeps one alias job, old-render. It has the old display name for each leg of the matrix, needs mctl-render, runs with always() and succeeds only when mctl-render's result is success. A skipped or cancelled new job fails the alias, because a skipped required check would count as passed. The pull request can then merge with the ruleset as it is. The order for the ruleset: add mctl-render (Ubuntu) and mctl-render (Debian 13, the Pi's mpv) next to the old two, merge, remove the old two, then delete old-render in a small pull request (deleting it before the old names leave the ruleset would block every pull request).

Why: only the Owner can edit the ruleset, a pull request that renames a required job without an alias can never pass its own checks, and an edit of the ruleset "in the same minute" cannot be done by anyone but the Owner. The alias costs one short job per leg for one release.

Cost / rules out: the alias waits for both legs of mctl-render, so a failing Debian leg also turns the Ubuntu alias red (the pull request is red either way). Adding the new names to the ruleset before this pull request is merged is fine, since the new jobs report on it too; but another open pull request that was started before it will not report the new names until it merges master.
