<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, Ask to join in the new panel (J-205, D175)

- New `mctl/asktojoin.py` keeps the requests: the number, the secret's hash, the limits, the switch, the hand-over of the token once. `auth.add_asked_device` pairs through the same path as a code and records who let the device in.
- Routes under `/api/access/ask` and `/api/access/asks`; the status tells an Owner of open and recently ended requests; hello says whether the node offers it. The server sets the cookie on the collect as it does on `/api/pair`.
- New panel: Ask to join and the waiting view on the Connect screen; for an Owner, a notice in the status line and a word on the node button, and the sheet "A device asks to join" opened only from them, holding one request, with the Owner question and Stop requests; the switch under Users and access. The classic panel is untouched.
- Tests: `tests/test_ask_to_join.py` (each rule), rows in `test_roles` and `test_carried_roles`, and `tests/ui/next-ask.js` in the new panel's browser suite at four widths. The browser harness raises the per-address limits, since every browser of the test comes from 127.0.0.1.
- After the security review: off by default (a new node and after a factory reset); nothing opens by itself, a hold and a key down go on when a request comes; Stop requests (15 min, Off); 10 minutes with no new request after 3 in a row not let in; the Guest line follows the guest lock; the sheet closes when its request ends; a factory reset ends every request; a device removed before it collects is told so; the Owner is checked again after the device is made; "not collected" is kept; the lock is ranked.
- Not tried on a node or a real phone.
