<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, Ask to join in the new panel (J-205, D175)

- New `mctl/asktojoin.py` keeps the requests: the number, the secret's hash, the limits, the switch, the hand-over of the token once. `auth.add_asked_device` pairs through the same path as a code and records who let the device in.
- Routes under `/api/access/ask` and `/api/access/asks`; the status tells an Owner of open and recently ended requests; hello says whether the node offers it. The server sets the cookie on the collect as it does on `/api/pair`.
- New panel: Ask to join and the waiting view on the Connect screen, the Owner's popup "A device asks to join" with one request at a time, the Owner question, and the switch under Users and access. The classic panel is untouched.
- Tests: `tests/test_ask_to_join.py` (each rule), rows in `test_roles` and `test_carried_roles`, and `tests/ui/next-ask.js` in the new panel's browser suite at four widths. The browser harness raises the per-address limits, since every browser of the test comes from 127.0.0.1.
- Not tried on a node or a real phone.
