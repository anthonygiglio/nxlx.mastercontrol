<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-30, The player says when the late-screen watch is off (follow-ups to #379)

- `nxlx-player serve` watches for a late screen only as the main process of nxlx-player.service. When it was not, and no screen was connected, nothing said so. It now logs one line at that start, with the check that failed (INVOCATION_ID, SYSTEMD_EXEC_PID or the cgroup). Nothing is logged when no watch was wanted: a screen is connected, or mctl-render fell back for another reason.
- Tests: the line and when it stays away, the reason for each check, and that the serve command hands `Player.serve` what `latescreen.for_service()` gave. None starts a watcher.
- Not tested on a node.
