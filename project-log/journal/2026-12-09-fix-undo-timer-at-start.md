<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-09, the conversion's undo timer fired at once

- Found on two real nodes: the undo timer carried OnBootSec=5min next to OnActiveSec=15min. systemd fires an OnBootSec timer straight away when it is started on a machine that has been up longer than that, so on a node up for weeks the undo service started the moment the conversion armed it. It only failed because the run still held the lock.
- Fix: the main timer keeps only OnActiveSec=15min. A second timer, nxlx-convert-undo-boot.timer (OnBootSec=5min, same service), is written and enabled but not started, so it comes alive at the next boot. Confirm, undo and the timer left without a journal remove both.
- Tests check that the main timer has no OnBootSec, that the boot timer is written and linked, and that confirm and undo remove both. Not yet tried on a node.
