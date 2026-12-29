<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-29, Opening /handover without the form leads to the panel

- Seen on a real node: a device opened a node that does not take devices from other nodes. The form was refused with its page, and in the same second the device asked for `GET /handover`, which answered `{"error": "not found"}` as bare JSON. The tab was left on a dead address instead of the PIN page.
- Over https, `GET` and `HEAD` of `/handover` and `/handover/switch` now answer 303 to `/`. The address is fixed; nothing of the request goes into it. Plain http still answers 404 with no redirect, as its `POST` does. The refusals of the form and the trust rules are unchanged.
- Tests: three in `tests/test_ticket_http.py` (the redirect with the switch off and on, plain http, an unknown host name).
- Not known: what makes the device ask again with a `GET`. Not tested on a node or a phone.
