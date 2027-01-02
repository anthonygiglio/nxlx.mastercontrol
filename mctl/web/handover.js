// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: Apache-2.0
// The page POST /handover answers with when a hand-over from another node is good (D132, D186): the move to the second
// step is made here, from this node's own page, because a redirect after a cross-site POST would not carry a
// SameSite=Strict cookie, and the second step needs this node's own.
location.replace('/handover');
