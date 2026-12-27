<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D185. A pull request runs fewer CI jobs; master, the night and a run by hand run them all (2026-12-27)

A pull request runs one Python (3.12), the effects on the context a Raspberry Pi 4 makes, the renderer on Debian 13 (the Pi's mpv) and the new panel in a browser. Four groups leave the pull request and run on a push to master, every night (09:17 UTC) and when the workflow is started by hand: the Python 3.9 legs (the four unit parts and the shader job), the effects on OpenGL ES and on desktop OpenGL, the renderer on Ubuntu, and the classic panel in a browser. Every other job is as before.

The ruleset "Protect master" no longer requires `test (3.9)`, `panel-ui`, `effects-gpu (desktop OpenGL)`, `effects-gpu (OpenGL ES)` and `pvj-render (Ubuntu)`: a required check that never reports would hold every pull request. The Owner edits the ruleset, before this change merges. No job reports green in the place of one that did not run.

Why: on 2026-12-27 one pull request ran 34 jobs for 19,360 seconds, and the four groups were 9,539 of them. GitHub runs a limited number of jobs at once, so several pull requests wait on each other, and each job is one more that can fail for no fault of the change (the flaky checks). What stays is what the nodes are: Debian 13 and its mpv, a Pi 4's drawing context, the panel that opens by default. Python 3.9 has no recorded reason and the nodes run 3.13; the classic panel is being removed.

Cost / rules out: a fault that shows only on Python 3.9, OpenGL ES, desktop OpenGL, the Ubuntu build or the classic panel is found after the merge, on master's run or at night, not before it. A pull request alone is not sooner by the clock: its longest job (the renderer on Debian 13, about 26 minutes) stays. Neither Python tested is the nodes' 3.13; adding it is a step of its own. GitHub tells of a failed nightly run by mail to the account that last changed the schedule, and stops the schedule after 60 days without a commit.
