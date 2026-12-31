<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-31, Opening another node signed in works from a real browser

- Seen on a real device: node-02 refused every hand-over (D132) with "the browser did not say which page the hand-over came from", and never asked node-01. The panel was served with `Referrer-Policy: no-referrer`, and under that policy a browser sends `Origin: null` with a form post. Measured in Chromium 141 between two https addresses. The tests had set the Origin by hand, so they passed.
- The Switch button of the confirm page had the same fault: `Origin: null` is sent under no-referrer even to the page's own node.
- Now the page that may post a hand-over form (over TLS, for a paired Operator or Owner, with at least one node to open: exactly when its policy names other nodes in form-action) is served with `strict-origin`, and the confirm page with `same-origin`. Everything else stays `no-referrer`. The other node's check is unchanged: `null` is still refused.
- What that gives away: the Referer of a request to another site is this node's https origin, never a path, and nothing goes to plain http. The node that receives the form is told the same origin by the form itself. The links to other nodes keep `noreferrer` and send none.
- Tests: the header for each kind of device and page, `null` refused at both addresses, and `tests/ui/next-handover.js`: two real nodes over TLS and a real Chromium, from the new panel and the classic one, plus the plain link and the Switch button. It fails with the old headers.
- Open: the confirm page is not reached between two nodes. The sign-in cookie is SameSite=Strict, so a browser does not send it with a form from another node, and an Owner at node-02 who comes over as an Operator is made an Operator without being asked (seen in Chromium). This was hidden while no hand-over succeeded. Not changed here.
- Not tested on a node, a phone, Safari or Firefox. By their source both send the real origin under strict-origin.
