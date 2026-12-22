<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-22, the new panel's Setup, its Basics (D162)

- Setup has Basics and Advanced in plain view; Startup, Schedule, Updates and System are built in the new panel. Projectors, Presets, Users and access, Network and every Advanced row open their classic page for one visit (`/#classic=<page>`, handled at the classic panel's start), and the choice of panel is kept.
- No route, field or setting is new. Restart the player is given to an Operator, as the node allows (the classic panel showed it to the Owner only).
- Held by `tests/ui/next-setup-basics.js` (called from `tests/ui/panel.test.js` after Control, and runnable alone) and `tests/test_next_panel.py`. The test fakes what the harness cannot do (an update, a restart, power off) and puts back the schedule, the start-up setting, the modules, its devices and the lock.
