<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-27, fewer CI jobs on a pull request (D185)

- `.github/workflows/nxlx.yml` picks each matrix by the event: a pull request gets one Python, one effects context, one renderer build and no classic panel job; a push to master, the nightly schedule and `workflow_dispatch` get the full set. A matrix cannot be cut by an `if`, so the lists are chosen with `fromJSON`; `panel-ui` has a job-level `if`.
- The checks `test (...)` and the old-name aliases of the renderer checks (D153) take the same lists as the jobs they wait for, so none waits for a leg that did not run.
- Measured before, PR 375 at 16f62e92 with nothing else queued: 34 jobs, 19,360 s, 28 min by the clock. The legs that leave: Python 3.9 4,321 s, two effects contexts 2,145 s, the renderer on Ubuntu 1,512 s, the classic panel 1,561 s.
- `tests/test_ci_shard.py` holds the two lists of each matrix, the schedule, and that the new panel's job runs on every pull request.
- Not proven until this pull request's own run: that GitHub accepts each `fromJSON` matrix, and the time after. The nightly run is not seen until the first night after the merge.
