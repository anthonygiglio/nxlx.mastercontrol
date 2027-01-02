<!-- SPDX-FileCopyrightText: 2027 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## A check that reads a SameSite=Strict cookie on a form from another site never sees one (2027-01-01)

The confirm page for a higher session passed its tests because they sent the cookie with the form by hand, which no browser does. A decision that needs this node's cookie is now made on a request from this node's own page, and a test of anything between two sites is made with a real browser and two addresses.
