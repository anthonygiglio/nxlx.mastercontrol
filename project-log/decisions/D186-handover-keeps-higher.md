<!-- SPDX-FileCopyrightText: 2027 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D186. A hand-over never replaces a stronger session on the other node (2027-01-01)

A browser that is already signed in at node B and comes over from node A with a lower role keeps the session it has and lands on B's panel as before. So does one that comes over with the same role, when its session at B was made at B (by the PIN, say) and not carried. A higher role replaces the session, and a carried session of the same role is renewed, as until now. There is no question and no Switch button any more: to be the lower role at B, log out there first.

To see the session, B takes a hand-over in two steps. The form from A is checked and spends the ticket, and B answers a page of its own with a handle in a cookie of its own (HttpOnly, Secure, SameSite=Strict, one minute, used once). That page moves to `GET /handover`, where the browser sends both cookies, and B compares and decides there. `POST /handover/switch` is removed.

Why the same role too: a carried session ends 24 hours after its home node last answered and does not carry on to a third node, so an Owner paired by PIN at both nodes would lose a lasting sign-in for a passing one by pressing Open.

Why two steps: B's cookie is SameSite=Strict and does not come with a form from another node, so B took an Owner for a browser that was not signed in and made it an Operator without a word; the confirm page of D132 was never shown. Loosening the cookie would open B to forms from any site. The second step is a GET with a cookie, not a form with the handle in the page, because the Android launcher catches the pop-up in a view that runs no script and opens the address of the form itself.

Cost / rules out: one more request in each hand-over. A is told of the hand-over and logs a sign-in even when B keeps the session it had. Somebody who wants the lower role must log out at B. One kept session does change: when it was itself carried from that same device and A now gives less, its role goes down at once, as at a lease check, and its cookie stays good. Adds to D132; replaces its confirm page (design/node-handover_2026-11-09.md, section 23).
