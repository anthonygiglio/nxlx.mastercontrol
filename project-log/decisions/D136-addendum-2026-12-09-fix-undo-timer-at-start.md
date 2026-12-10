<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## Addendum to D136 (2026-12-09): the restart undo is a second, boot-only timer

The design is unchanged: unless `sudo nxlx-convert --confirm` runs, the undo happens 15 minutes after arming, or about 5 minutes after a restart, and never during the run itself.

How it is done changes. One timer cannot do both, because OnBootSec in a timer that is started on a machine that has long been up fires at once. So there are two unit files: nxlx-convert-undo.timer with OnActiveSec=15min only (enabled and started), and nxlx-convert-undo-boot.timer with OnBootSec=5min (enabled, never started during the run, so it only becomes active at the next boot). Both start nxlx-convert-undo.service, and every place that takes the undo away takes both.
