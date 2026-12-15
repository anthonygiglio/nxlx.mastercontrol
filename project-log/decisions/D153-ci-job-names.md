<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D153. CI job names change with an alias for the old ones for one release (2026-12-14)

The rename (D135) gives three jobs new names, and the ruleset "Protect master" requires checks by name:

| Old name (required today) | New name |
| --- | --- |
| pvj-render (Ubuntu) | mctl-render (Ubuntu) |
| pvj-render (Debian 13, the Pi's mpv) | mctl-render (Debian 13, the Pi's mpv) |
| pvj-link (Debian 13) | nxlx-link (Debian 13) |
| pvj-raster (Debian 13) | nxlx-raster (Debian 13) |

The workflow file and its name changed too (pvj.yml to nxlx.yml, "nxlx platform layer"); a check is named by its job, so that needs nothing in the ruleset.

What was decided: nxlx.yml keeps three alias jobs (old-render, old-link, old-raster). Each has the old display name, needs the new job, runs with always() and succeeds only when the new job's result is success. A skipped or cancelled new job fails its alias, because a skipped required check would count as passed. The pull request can then merge with the ruleset as it is. The order for the ruleset: add the four new names next to the old ones, merge, remove the four old names, then delete the three alias jobs in a small pull request (deleting them before the old names leave the ruleset would block every pull request).

Why: only the Owner can edit the ruleset, a pull request that renames a required job without an alias can never pass its own checks, and an edit of the ruleset "in the same minute" cannot be done by anyone but the Owner. The alias costs three short jobs (a few seconds each) for one release.

Cost / rules out: the alias for mctl-render is one job per leg of the matrix, but it waits for both legs, so a failing Debian leg also turns the Ubuntu alias red (the pull request is red either way). Adding the new names to the ruleset before this pull request is merged is fine, since the new jobs report on it too; but another open pull request that was started before it will not report the new names until it merges master.
