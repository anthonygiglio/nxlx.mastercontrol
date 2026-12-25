# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Ask to join (D176): a device with no code asks, and an Owner lets it in from the panel.

The way it goes:

* A device that is not paired asks (POST /api/access/ask {name, tz}). The node makes a request that lives ASK_SECONDS,
  draws a two digit number for it and answers with that number and a long random REQUEST SECRET. The secret is the
  asker's only hold on the request: it is in the answer's body, never in an address, and the page keeps it in memory.
  The number is only for the two people to compare; nothing ever takes it as a credential.
* Every signed-in Owner's panel reads the open requests (the status, `asks`) and shows them one at a time. An Owner
  picks Guest, Operator or Owner, or Refuse (POST /api/access/asks/answer). Only that answer, from an Owner the gate let
  through, makes a device: through Auth.add_asked_device, the same record as a pairing by code, with `via` "ask" and
  `by` the answering Owner device's name.
* The asker waits (POST /api/access/ask/wait {secret}, about every 1.5 seconds). Once it is let in, the next wait hands
  over the new device's token, once, and the request is gone. A token that is not collected within COLLECT_SECONDS is
  taken back (the device is removed): a request that grants something nobody collected grants nothing.

The limits, all in memory (a restart clears every request):

* at most MAX_OPEN requests wait at once, and one per client address (a new ask from the same address ends its own);
* ASK_PER_CLIENT asks per client in ASK_PER_CLIENT_WINDOW, ASK_GLOBAL for all clients in ASK_GLOBAL_WINDOW: counted
  apart from the PIN's guesses, so asking never locks out pairing by code and a wrong code never stops asking;
* a client address that was refused cannot ask again for REFUSED_COOL seconds;
* after STREAK requests in a row that ended refused or unanswered, with no let-in between, the node takes no new
  request for STREAK_PAUSE seconds (an Owner's let-in starts the count again);
* an Owner can stop requests for PAUSE_SECONDS from the sheet ("15 min"), or switch the feature off;
* no two waiting requests have the same number;
* the name is cleaned as every device name is (auth.clean_name: 40 characters, no control characters);
* the Owner role is offered only for a request made where the PIN would be taken (`owner_ok`: over the secure
  connection, or anywhere while owner access is not https-only, D79), and the token is handed over only on a
  connection of the same kind as the one the request was made on;
* the whole feature is an Owner's switch, `ask_to_join.enabled`, OFF unless exactly true (a stranger on the venue's
  network could otherwise put notices on an Owner's panel during a show); switched off, every waiting request ends and
  a new one is refused.
"""

import hashlib
import hmac
import ipaddress
import secrets
import threading
import time

from . import auth as auth_mod
from . import locks
from .auth import AuthError

SETTINGS_KEY = "ask_to_join"
ASK_SECONDS = 120               # a request lives this long
MAX_OPEN = 3                    # requests waiting at once, for the whole node
ASK_PER_CLIENT, ASK_PER_CLIENT_WINDOW = 3, 300.0      # asks from one client address in this many seconds
ASK_GLOBAL, ASK_GLOBAL_WINDOW = 12, 600.0              # asks from all clients together in this many seconds
REFUSED_COOL = 60.0             # a refused client address asks again after this long
STREAK, STREAK_PAUSE = 3, 600.0 # this many refused or unanswered in a row: no new request for this long
PAUSE_SECONDS = 900.0           # an Owner's "Stop requests: 15 min"
COLLECT_SECONDS = 30.0          # a let-in device collects its token within this long, else the device is removed
KEEP_SECONDS = 30.0             # an ended request is kept this long, so the asker and the Owners' panels learn how it ended
NUMBERS = range(10, 100)        # the number both screens show: always two digits
SECRET_BYTES = 32               # the request secret: 256 random bits
ROLES = ("view", "live", "full")
ENDS = ("let in", "refused", "expired", "cancelled", "switched off", "stopped", "not collected", "removed", "reset")


class AskOff(AuthError):
    """Ask to join is switched off on this node."""


class AskLimit(AuthError):
    """Too many requests (open, from this client, from all) or a refused client too soon. `retry_after` says when."""


class AskGone(AuthError):
    """No such request (a wrong secret, an id that is not open, or one already collected)."""


class AskAnswered(AuthError):
    """The request was answered already (by another Owner) or ended: `how` says how."""

    def __init__(self, message, how=None):
        super().__init__(message)
        self.how = how


def stored_on(section):
    """The switch as it is read everywhere: on only when the file says exactly true. Off by default (D176): on a new
    node and after a factory reset nobody can send notices to an Owner's panel until an Owner switches it on."""
    return isinstance(section, dict) and section.get("enabled") is True


def browser_of(agent):
    """The browser's family from its User-Agent, as one word for an Owner to read. Only fixed words come out of here."""
    ua = agent if isinstance(agent, str) else ""
    for needle, word in (("Edg/", "Edge"), ("EdgiOS", "Edge"), ("EdgA/", "Edge"), ("SamsungBrowser", "Samsung Internet"),
                         ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("FxiOS", "Firefox"), ("CriOS", "Chrome"),
                         ("Chrome/", "Chrome"), ("Chromium/", "Chrome")):
        if needle in ua:
            return word
    if "Safari/" in ua or ("AppleWebKit" in ua and ("iPhone" in ua or "iPad" in ua)):
        return "Safari"
    return "A browser"


def where_of(client):
    """'on this network' for an address of a local network (private, link-local or loopback), else 'from another
    network'. From the connection's own address, never from a header."""
    try:
        ip = ipaddress.ip_address(str(client).split("%")[0])
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        local = ip.is_private or ip.is_link_local or ip.is_loopback
    except ValueError:
        local = False
    return "on this network" if local else "from another network"


def _hash(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


class AskToJoin:
    def __init__(self, auth, settings, owner_ok=None, clock=time.monotonic, log=None):
        """`owner_ok(secure)`: may an Owner be let in for a request made on a connection of this kind (the API gives the
        rule of D79: the secure connection, or any while owner access is not https-only). `log(line)`: journal lines."""
        self.auth = auth
        self.settings = settings
        self._owner_ok = owner_ok or (lambda secure: True)
        self._clock = clock
        self._log = log or (lambda line: None)
        self._lock = locks.make("asks")          # its place in the order: mctl/locks.py (auth's and the settings' locks are taken under it)
        self._asks = {}             # id -> the request (see ask())
        self._made = {}             # client -> [when it asked], within ASK_PER_CLIENT_WINDOW
        self._made_all = []         # when anyone asked, within ASK_GLOBAL_WINDOW
        self._cool = {}             # client -> until when it may not ask (refused)
        self._done = []             # how requests ended, for the Owners' panels: {id, name, how, role?, by?, at}
        self._streak = 0            # requests in a row that ended refused or unanswered
        self._held_until = 0.0      # no new request before this (the streak's pause)
        self._paused_until = 0.0    # nor before this (an Owner's "15 min")

    # --- the switch -----------------------------------------------------------------------------
    def enabled(self):
        return stored_on(self.settings.data.get(SETTINGS_KEY))

    def paused_for(self):
        """Seconds an Owner's "15 min" still holds new requests off (0: not paused)."""
        return max(0, int(self._paused_until - self._clock() + 0.999))

    def held_for(self):
        """Seconds the streak's hold (STREAK requests in a row nobody let in) still keeps new requests off (0: none)."""
        return max(0, int(self._held_until - self._clock() + 0.999))

    def offered(self):
        """Whether the Connect screen offers it: switched on and not stopped by an Owner for a while."""
        return self.enabled() and self.paused_for() == 0

    def pause(self, by=None):
        """An Owner's "Stop requests: 15 min": no new request for PAUSE_SECONDS; the waiting ones end ("stopped")."""
        with self._lock:
            lines = self._prune()
            self._paused_until = self._clock() + PAUSE_SECONDS
            for rec in list(self._asks.values()):
                if rec["state"] == "waiting":
                    self._end(rec, "stopped", by=auth_mod.clean_name(by) if by else None)
        self._flush(lines)
        return self.paused_for()

    def clear(self, how="reset"):
        """A factory reset or the removal of every device: every request ends, and a device let in whose token was not
        collected is removed. The asker's next wait says so."""
        with self._lock:
            gone = []
            for rec in list(self._asks.values()):
                if rec["state"] == "waiting":
                    self._end(rec, how)
                elif rec["state"] == "let in" and "token" in rec:
                    gone.append(rec["device"]["id"])
                    self._end(rec, how)
            self._streak, self._held_until, self._paused_until = 0, 0.0, 0.0
            self._cool.clear()
            for ident in gone:
                self.auth.revoke(ident)

    def set_enabled(self, on, by=None):
        """Switch the feature. Off ends every waiting request ("switched off"); on (even when it is on already) ends an
        Owner's "15 min" and the streak's hold, and starts the count again. Returns the new state."""
        if not isinstance(on, bool):
            raise AuthError('"on" must be true or false')
        with self._lock:
            with self.settings.lock:
                before = self.settings.data.get(SETTINGS_KEY)
                self.settings.data[SETTINGS_KEY] = {"enabled": on}
                try:
                    self.settings.save()
                except OSError:
                    if before is None:
                        self.settings.data.pop(SETTINGS_KEY, None)
                    else:
                        self.settings.data[SETTINGS_KEY] = before
                    raise
            if not on:
                for rec in list(self._asks.values()):
                    if rec["state"] == "waiting":
                        self._end(rec, "switched off")
            else:
                self._paused_until = self._held_until = 0.0      # (switched on again: an Owner's "15 min" and the hold are over)
                self._streak = 0
        return on

    # --- inside the lock ------------------------------------------------------------------------
    def _end(self, rec, how, **extra):
        """End a request. Call with the lock held."""
        rec["state"], rec["ended"] = how, self._clock()
        if how != "let in":
            rec.pop("token", None)
        done = {"id": rec["id"], "name": rec["name"], "how": how, "at": rec["ended"]}
        done.update({k: v for k, v in extra.items() if v is not None})
        self._done.append(done)
        self._done = self._done[-16:]
        if how == "let in":
            self._streak = 0
        elif how in ("refused", "expired"):
            self._streak += 1
            if self._streak >= STREAK:
                self._streak = 0
                self._held_until = rec["ended"] + STREAK_PAUSE
                self._log("nxlx-web: ask to join: %d requests in a row were refused or not answered; no new request for %d minutes"
                          % (STREAK, STREAK_PAUSE // 60))

    def _prune(self):
        """Run out what has run out. Call with the lock held. Returns the journal lines to write after it."""
        t, lines, gone = self._clock(), [], []
        for rec in list(self._asks.values()):
            if rec["state"] == "waiting" and rec["expires"] <= t:
                self._end(rec, "expired")
                lines.append("nxlx-web: ask to join: nobody answered %r from %s" % (rec["name"], rec["client"]))
            elif rec["state"] == "let in" and "token" in rec and rec["collect_by"] <= t:
                gone.append(rec["device"]["id"])
                self._end(rec, "not collected")
                lines.append("nxlx-web: ask to join: %r was let in but did not collect its token; the device was removed" % rec["name"])
            if rec["state"] != "waiting" and "token" not in rec and t - rec.get("ended", t) >= KEEP_SECONDS:
                del self._asks[rec["id"]]
        self._done = [d for d in self._done if t - d["at"] < KEEP_SECONDS]
        for client in [c for c, until in self._cool.items() if until <= t]:
            del self._cool[client]
        for client in list(self._made):
            self._made[client] = [x for x in self._made[client] if t - x < ASK_PER_CLIENT_WINDOW]
            if not self._made[client]:
                del self._made[client]
        self._made_all = [x for x in self._made_all if t - x < ASK_GLOBAL_WINDOW]
        for ident in gone:
            self.auth.revoke(ident)
        return lines

    def _find(self, secret):
        """The request whose secret this is, or None. Every request is compared, in constant time."""
        if not isinstance(secret, str) or not secret or len(secret) > 200:
            return None
        h, found = _hash(secret), None
        for rec in self._asks.values():
            if hmac.compare_digest(rec["secret_hash"], h):
                found = rec
        return found

    def _flush(self, lines):
        for line in lines:
            self._log(line)

    # --- the asker ------------------------------------------------------------------------------
    def ask(self, name, agent, client, secure, tz=None):
        """A new request. Returns (secret, what the asker is shown). Raises AskOff, AskLimit."""
        if not self.enabled():
            raise AskOff("asking to join is switched off on this node")
        client = str(client)
        with self._lock:
            lines = self._prune()
            try:
                t = self._clock()
                until = self._cool.get(client, 0)
                if until > t:
                    raise AskLimit("an Owner refused this device a moment ago; wait a little", retry_after=int(until - t) + 1)
                if self._paused_until > t:
                    raise AskOff("an Owner stopped requests to join for a while", retry_after=int(self._paused_until - t) + 1)
                if self._held_until > t:
                    raise AskLimit("%d requests in a row were not let in, so this node takes no new one for a while" % STREAK,
                                   retry_after=int(self._held_until - t) + 1)
                mine = self._made.get(client, [])
                if len(mine) >= ASK_PER_CLIENT:
                    raise AskLimit("this device asked %d times in a few minutes; wait a little" % ASK_PER_CLIENT,
                                   retry_after=int(ASK_PER_CLIENT_WINDOW - (t - mine[0])) + 1)
                if len(self._made_all) >= ASK_GLOBAL:
                    raise AskLimit("devices asked to join too often in the last minutes; wait a little",
                                   retry_after=int(ASK_GLOBAL_WINDOW - (t - self._made_all[0])) + 1)
                for rec in list(self._asks.values()):           # one waiting request per client address: a new one ends its own
                    if rec["state"] == "waiting" and rec["client"] == client:
                        self._end(rec, "cancelled")
                waiting = [r for r in self._asks.values() if r["state"] == "waiting"]
                if len(waiting) >= MAX_OPEN:
                    raise AskLimit("%d devices are asking already; try again in a minute" % MAX_OPEN,
                                   retry_after=int(min(r["expires"] for r in waiting) - t) + 1)
                taken = {r["number"] for r in waiting}
                number = secrets.choice([n for n in NUMBERS if n not in taken])
                secret = secrets.token_urlsafe(SECRET_BYTES)
                rec = {"id": secrets.token_hex(8), "secret_hash": _hash(secret), "number": number,
                       "name": auth_mod.clean_name(name), "browser": browser_of(agent), "where": where_of(client),
                       "client": client, "secure": bool(secure), "tz": tz if isinstance(tz, str) and len(tz) <= 64 else None,
                       "created": t, "expires": t + ASK_SECONDS, "state": "waiting"}
                self._asks[rec["id"]] = rec
                self._made.setdefault(client, []).append(t)
                self._made_all.append(t)
                return secret, self._asker(rec)
            finally:
                self._flush(lines)

    def _asker(self, rec):
        out = {"state": rec["state"], "number": rec["number"], "name": rec["name"],
               "seconds_left": max(0, int(rec["expires"] - self._clock()))}
        return out

    def wait(self, secret, secure):
        """How the request stands, for the holder of its secret: {"state": "waiting", ...}; once let in, the token and
        the device, once (the request is then gone); or how it ended. Raises AskGone for a wrong secret or a request
        that is gone, AuthError when this connection is not of the kind the request was made on."""
        with self._lock:
            lines = self._prune()
            try:
                rec = self._find(secret)
                if rec is None:
                    raise AskGone("no such request: it ended, or was collected")
                if rec["secure"] != bool(secure):
                    raise AuthError("ask on the same connection you asked on")
                if rec["state"] == "let in" and "token" in rec and self.auth.device(rec["device"]["id"]) is None:
                    self._end(rec, "removed")         # (removed before it collected its token: no dead token is handed over)
                    return self._asker(rec)
                if rec["state"] == "let in" and "token" in rec:
                    token = rec.pop("token")
                    del self._asks[rec["id"]]
                    return {"state": "let in", "token": token, "device": dict(rec["device"]), "tz": rec["tz"], "by": rec["by"]}
                return self._asker(rec)
            finally:
                self._flush(lines)

    def cancel(self, secret):
        """The asker gives up. True when a waiting request ended."""
        with self._lock:
            lines = self._prune()
            try:
                rec = self._find(secret)
                if rec is None or rec["state"] != "waiting":
                    return None
                self._end(rec, "cancelled")
                return dict(name=rec["name"], client=rec["client"])
            finally:
                self._flush(lines)

    # --- the Owners -----------------------------------------------------------------------------
    def for_owners(self):
        """The waiting requests, oldest first, and how the recent ones ended: what an Owner's panel shows. Only what the
        node knows or made; the name is the cleaned one, the browser and the network are fixed words. While the feature
        is off: nothing (no request can be answered then)."""
        if not self.enabled():
            return {"open": [], "done": [], "paused": 0, "held": 0}
        with self._lock:
            lines = self._prune()
            t = self._clock()
            waiting = sorted((r for r in self._asks.values() if r["state"] == "waiting"), key=lambda r: r["created"])
            out = {"open": [{"id": r["id"], "name": r["name"], "browser": r["browser"], "where": r["where"], "number": r["number"],
                             "seconds_left": max(0, int(r["expires"] - t)), "owner": bool(self._owner_ok(r["secure"]))}
                            for r in waiting],
                   "done": [{k: v for k, v in d.items() if k != "at"} for d in self._done],
                   "paused": max(0, int(self._paused_until - t + 0.999)),
                   "held": max(0, int(self._held_until - t + 0.999))}
        self._flush(lines)
        return out

    def answer(self, ident, choice, owner, check=None):
        """An Owner's answer: choice "view", "live", "full" or "refuse". Under one lock, so two Owners answering at
        once give one answer: the second gets AskAnswered. "full" only where owner_ok says so. `check()` is asked
        before anything is made (the answering device is still paired) and again after: a device made for an Owner who
        was removed meanwhile is taken back (as `invite` does). Returns {"how", "name", "role"?, "device"?}."""
        if choice not in ROLES + ("refuse",):
            raise AuthError("answer view, live, full or refuse")
        if not self.enabled():
            raise AskOff("Ask to join is switched off on this node")
        by = auth_mod.clean_name((owner or {}).get("name"))
        with self._lock:
            lines = self._prune()
            try:
                rec = self._asks.get(ident) if isinstance(ident, str) else None
                if rec is None:
                    done = next((d for d in reversed(self._done) if d["id"] == ident), None) if isinstance(ident, str) else None
                    if done:
                        raise AskAnswered("this request was answered already", done)
                    raise AskGone("no such request")
                if rec["state"] != "waiting":
                    raise AskAnswered("this request was answered already",
                                      next((d for d in reversed(self._done) if d["id"] == ident), {"how": rec["state"]}))
                if choice == "full" and not self._owner_ok(rec["secure"]):
                    raise AuthError("this device asked over plain http, and owner access is https-only: let it in as a Guest or "
                                    "an Operator, or have it pair over https:// with the PIN")
                if check is not None and not check():
                    raise auth_mod.NotPaired("this device is no longer paired")
                if choice == "refuse":
                    self._end(rec, "refused", by=by)
                    self._cool[rec["client"]] = self._clock() + REFUSED_COOL
                    return {"how": "refused", "name": rec["name"], "by": by, "client": rec["client"]}
                token, device = self.auth.add_asked_device(rec["name"], choice, by=by, secure=rec["secure"])
                if check is not None and not check():
                    self.auth.revoke(device["id"])
                    raise auth_mod.NotPaired("this device is no longer paired")
                rec["token"], rec["device"], rec["by"] = token, device, by
                rec["collect_by"] = self._clock() + COLLECT_SECONDS
                self._end(rec, "let in", role=choice, by=by)
                return {"how": "let in", "name": rec["name"], "role": choice, "by": by, "device": device, "client": rec["client"]}
            finally:
                self._flush(lines)
