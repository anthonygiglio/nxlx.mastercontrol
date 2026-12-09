<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-08, README and HANDOFF hardware status

- The README said only one Raspberry Pi 4 had been tested. It now also says why the fork began (two spare Pis, a Pi 3 Model B and a Pi 4) and records the one overnight mini PC test (Lenovo M710q, Debian 13, 13 to 14 November 2026; 4K at 60 frames a second on Classic only). The Pi 3 Model B (node-02) is noted as used for some tests.
- The README states that the crossfade leak found on the New renderer was fixed on 15 November 2026, but the merged fix has had no hour-long soak and no Pi measurement yet. Other Pi models, other PCs and laptops are listed as untested.
- The aim (a mini PC for permanent installs, an old laptop in time) is written as a goal, not as tested.
- HANDOFF.md no longer says x86 or the Pi 3 never ran: the node-02 and node-03 rows, the never-run list and the not-tested list match. MANUAL.md line 7 matches the README. Docs only, no code changed.
