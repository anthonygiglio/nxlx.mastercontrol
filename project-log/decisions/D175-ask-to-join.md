<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## D175. Ask to join: a device with no code asks, an Owner lets it in (2026-12-24)

The new panel's Connect screen has a second way in, **Ask to join** (J-205). The device asks the node; every signed-in Owner's new panel shows "A device asks to join" with the device's name, its browser, its network and a two digit number that the asking screen shows too; the Owner picks Guest, Operator or Owner (Owner asks once more) or Refuse. The classic panel stays as it is.

The rules, kept by the node (`mctl/asktojoin.py`):

- A request grants nothing. Only an answer from an Owner whose session may act as Owner under D79 pairs the device, through `auth.add_asked_device`: the same `_add_device` path, record and room rules as pairing by code, with `via: "ask"` and `by`, the answering Owner's device name. A Guest let in this way expires as a Guest from a code does.
- The request secret is `secrets.token_urlsafe(32)`, made by the node, kept only as its sha256 and in memory only (a restart ends every request); it travels in POST bodies, never in an address. The two digit number (10 to 99, drawn with `secrets.choice` among the numbers no open request has) is for the people to compare and is accepted as nothing.
- The token is handed once, in the answer to `/api/access/ask/wait`, to the holder of the secret and over the same kind of connection (http or https) the request was made on, with the cookie and revoke rules of `/api/pair`. A device let in whose token is not collected within 30 s is removed again.
- While owner access is https-only, a device that asked over http:// is not offered Owner and the node refuses that answer; Guest and Operator stay possible.
- Limits, counted apart from PIN guesses: 3 open requests in all, 1 per client address (a new ask from an address ends its waiting one), 2 minutes each, 3 asks per address in 5 minutes, 12 for the node in 10 minutes, 60 s for an address after a refusal. Names are cleaned and cut to 40 characters as every device name is (a name over 200 characters is refused); the panel draws every word with textContent.
- An Owner's switch, Setup > Users and access > Ask to join, on unless switched off (`ask_to_join` in the settings, never in a box-care file). While off the button is not offered and the node refuses asking; switching off ends the waiting requests. Everything under `/api/access` is refused to remote support, so a support session can neither ask nor answer, and hello does not offer it there.
- What an Owner sees of the asker comes from the node: the cleaned name, a browser word from a fixed list chosen by the user agent, "on this network" (a private, link-local or loopback address) or "from another network". Nothing the asker sends changes the roles offered.
- Each request, answer and outcome is an event ("signin") and a journal line, as pairing is.

Routes: `POST /api/access/ask`, `/api/access/ask/wait`, `/api/access/ask/cancel` (no role; also in `policy.LEGACY_LIVE`, since they need none), `/api/access/asks/answer` and `/api/access/asks/switch` (Owner). The status carries `asks` for an Owner only.

Why: a visitor or a new staff member with no code had no way in without someone making and reading out a code. Comparing a number on two screens is the usual way to make sure the right device is let in. Cost / rules out: anyone on the network can make a request and an Owner's panel pops up for it, which the limits keep small; an Owner who does not compare the number can let in the wrong device. The browser word is what the user agent claims. Tested on a computer with Chromium only, not on a node or a real phone.
