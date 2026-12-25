# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Device pairing and access control.

* A 6 digit PIN (shown on the node) pairs a phone or tablet and yields a token. Every new PIN has PIN_LENGTH digits,
  the shape of every other code a person types (D174). A 4 digit PIN is still taken where one is set (set_pin, the
  tests); a real node makes a new PIN at every start, so its PIN has 6 digits. A new PIN never equals a live 6 digit
  code, and a new code never equals the PIN: the two are disjoint, so a 6 digit secret means one thing only.
* Tokens are random 192-bit values; only their SHA-256 is stored.
* Roles: view (read only) < live (play and mix) < full (everything).
* A paired full-access device can also make short-lived JOIN CODES (6 digits) for guests (view) or presenters (live).
  They are meant to be shown on the display, so they can never give full access, they expire, they work a limited
  number of times, and only a few can exist at once. They live in memory only: a restart clears them.
* A presenter (live) may make and end the GUEST code, within PRESENTER_JOIN_MINUTES and PRESENTER_JOIN_MAX_USES, and
  nothing else (D48; the API decides what a role may ask for, this module keeps the limits and who made a code).
* Bounds (review of D48): at most MAX_DEVICES paired devices, of which FULL_RESERVED places are kept for full-access
  devices, so guests and presenters can never fill the list and keep the owner's PIN from pairing; at most
  PRESENTER_CODES_PER_HOUR guest codes made by presenters in an hour; and a device that joined with a GUEST code is
  dropped once it has not been used for GUEST_IDLE_DAYS (its last use is written down at most once a day).
* A CONTROLLER CODE (D61) is one more 6 digit code, made only by a deliberate hold on a MIDI controller plugged into
  the box and drawn only on the box's display, for someone who stands at the box with no paired device. It has its
  own single place here, apart from the join codes: it works once, for CONTROLLER_SECONDS, is never listed with its
  digits, and at most CONTROLLER_PER_HOUR are made in an hour. Its "join" kind pairs a presenter, its "owner" kind
  a full-access device. Both need the box setting `controller_code` (off unless a full-access device switched it
  on; the owner kind has its own switch), which is read again when the code is used.
* RECOVERY CODES (D81): a set of RECOVERY_COUNT one-time codes an owner prints and keeps, for the day every owner
  device is lost. Each is RECOVERY_LENGTH symbols from RECOVERY_ALPHABET (no look-alikes; typed case-blind, spaces
  and dashes ignored), about 59 bits. They are kept in `settings["recovery"]["codes"]` as one salt per set and one
  scrypt hash per code, shown once when made, and never again. A code is redeemed through pair(), in the `pin`
  field: one lock, one throttle; one scrypt per attempt whether a set exists or not, and the same answer for a wrong
  code as for no set. Burning the code and adding the device is one save, so two devices racing one code get one
  winner. `recovery` is a key an older release keeps and ignores (no schema change).
* ASK TO JOIN (D175, mctl/asktojoin.py): an Owner lets in a device that asked; add_asked_device makes its record, as
  a pairing by code does, with `via` "ask" and `by` the answering Owner device's name. A Guest let in so expires as a
  guest from a code does.
* The PIN is stored as a salted scrypt hash. Because it is short, guessing is
  throttled per client and globally, and comparisons are constant-time. The PIN in clear is known to the run that
  made it (`current_pin`), and a paired full-access device may read it back (`show_pin`, D77; rate limited, and
  the API writes a journal line each time). A run that started without making a new PIN does not know it.
"""

import hashlib
import hmac
import secrets
import threading
import time
import unicodedata

ROLES = {"view": 1, "live": 2, "full": 3}
PIN_LENGTH = 6                                  # every new PIN (D174): the shape of the join codes
PIN_LENGTHS = (4, 6)                            # what a PIN may be: 4 digits for one made by an older release
JOIN_LENGTH = 6
JOIN_ROLES = ("view", "live")
MAX_JOINS = 4
JOIN_MIN_MINUTES, JOIN_MAX_MINUTES, JOIN_DEFAULT_MINUTES = 1, 120, 15
JOIN_MAX_USES, JOIN_DEFAULT_USES = 50, 20
PRESENTER_JOIN_MINUTES = (15, 60, 120)          # what a presenter may choose for a guest code: the panel's own three choices
PRESENTER_JOIN_MAX_USES = 20
JOIN_MAKERS = ("owner", "presenter")
PRESENTER_CODES_PER_HOUR = 6                    # guest codes made by presenters (all of them together) in any hour
MAX_DEVICES = 200                               # paired devices in all
FULL_RESERVED = 20                              # of those, places only a full-access device can take
SHARED_VIA = ("controller", "node")             # a full-access device that came in this way is counted with the guests: the reserved places are for the PIN
NODE_DEVICES_PER_SOURCE = 8                     # devices carried from one other node (D132): the ninth from a different device is refused
MAX_LENT = 16                                   # nodes one device may be lent to at once (D132 leases): the oldest is forgotten past this
GUEST_IDLE_DAYS = 7                             # a device that joined with a guest code goes when unused this long
SEEN_EVERY = 86400                              # its last use is saved at most this often (seconds)
CONTROLLER_KINDS = {"join": "view", "owner": "full"}    # a code shown from a controller: its kind -> the role it pairs. "join" is a
                                                        # GUEST since D80: the Operator is close to an owner, and nobody has to be there for this code
CONTROLLER_SECONDS = 120                        # it works for this long
CONTROLLER_PER_HOUR = 6                         # and this many are made in any hour, of both kinds together
PER_CLIENT_FAILS, PER_CLIENT_WINDOW = 5, 60.0
GLOBAL_FAILS, GLOBAL_WINDOW = 20, 600.0
LOCKOUT_SECONDS = 60.0
PIN_SHOWS, PIN_SHOW_WINDOW = 10, 300.0          # a full-access device may ask for the PIN this often (D77)
RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"   # no 0 and O, no 1, I and L: what is on paper cannot be misread
RECOVERY_LENGTH, RECOVERY_GROUP, RECOVERY_COUNT = 12, 4, 8    # 12 symbols of 31 is about 59 bits; 8 codes per set (D81)
RECOVERY_LOG = 20                               # events kept for the owners (a code used, the PIN shown for a stick)
_NO_SET_SALT = b"nxlx-no-recovery-set"          # scrypt runs against this when no set exists, so timing says nothing


class AuthError(Exception):
    def __init__(self, message, retry_after=None):
        super().__init__(message)
        self.retry_after = retry_after


class JoinExists(AuthError):
    """A code for that role is active, and the caller did not say it may be replaced."""


class JoinLimit(AuthError):
    """Presenters have made as many guest codes this hour as they may. `retry_after` says when the next is possible."""


class TooManyDevices(AuthError):
    """The list of paired devices is full for this kind of device. Not a wrong guess."""


class ControllerOff(AuthError):
    """Codes from a controller are switched off on this box, or the full-access kind is."""


class NotPaired(AuthError):
    """The device that asked is no longer paired (removed while its request was on its way)."""


class PinNotHere(AuthError):
    """The right PIN came on a connection that may not take it (plain http while owner access is https-only, D79).
    It crossed the network in the clear, so it was replaced before this was raised (D174)."""


def controller_setting(section):
    """The `controller_code` section as the two switches it means, whatever a file holds: anything that is not
    exactly true is off, and the full-access kind counts only beside the first switch. Every reader of the section
    goes through this, so a stale `"owner": true` beside `"enabled": false` is off everywhere and stays off when
    the first switch is turned on."""
    c = section if isinstance(section, dict) else {}
    on = c.get("enabled") is True
    out = {"enabled": on, "owner": on and c.get("owner") is True}
    if c.get("join") == "live":          # the join kind pairs an Operator: the owner's choice (D80). Absent: a Guest. An
        out["join"] = "live"             # older release drops the key and pairs what it always paired
    return out


def generate_pin():
    return "%0*d" % (PIN_LENGTH, secrets.randbelow(10 ** PIN_LENGTH))


def pin_shape(text):
    """Whether `text` has the shape of a PIN (4 or 6 ASCII digits). Only the shape, never whether it is right."""
    return isinstance(text, str) and len(text) in PIN_LENGTHS and text.isascii() and text.isdigit()


def _scrypt(secret, salt):
    return hashlib.scrypt(secret.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)


def generate_recovery_code():
    return "".join(secrets.choice(RECOVERY_ALPHABET) for _ in range(RECOVERY_LENGTH))


def format_recovery_code(code):
    """XXXX-XXXX-XXXX, for paper."""
    return "-".join(code[i:i + RECOVERY_GROUP] for i in range(0, len(code), RECOVERY_GROUP))


def normalise_recovery(text):
    """What a person typed as the symbols of a recovery code (upper case, spaces and dashes dropped), or None when it
    is not the shape of one: then pair() treats the text as a PIN. Only the shape is decided here, never whether
    the code is right."""
    if not isinstance(text, str) or len(text) > 4 * RECOVERY_LENGTH:
        return None
    bare = "".join(c for c in text.upper() if c not in " -\t")
    if len(bare) != RECOVERY_LENGTH or any(c not in RECOVERY_ALPHABET for c in bare):
        return None
    return bare


def clean_name(name):
    """A device's name as it is kept: no control or format characters (Unicode Cc and Cf: a bell, a zero-width space,
    a direction override), at most 40, never empty. Where a device is added; an older record is read as it is."""
    text = "".join(c for c in str(name or "") if unicodedata.category(c) not in ("Cc", "Cf")).strip()
    return text[:40] or "device"


def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Auth:
    def __init__(self, settings, clock=time.monotonic, now=time.time, rotate_on_start=False):
        self.settings = settings
        self._clock = clock
        self._now = now
        self._fails = {}        # client -> [timestamps]
        self._global_fails = []
        self._locked_until = {}  # client or "*" -> time
        self.last_seen = {}
        self._addresses = {}    # device id -> (client address, monotonic): where it last asked from. Memory only (D78)
        self._pair_lock = threading.Lock()  # one PIN attempt at a time, so the counters are exact
        self._joins = {}        # code -> {"role", "expires" (monotonic), "uses"}
        self._presenter_made = []   # when (monotonic) presenters made guest codes, within the last hour
        self._controller = None     # the code shown from a controller: {"code", "kind", "expires" (monotonic), "shown" (wall)}
        self._controller_made = []  # when (monotonic) such codes were made, within the last hour
        self.controller_last = None  # the one before: {"kind", "shown", "ended" (wall), "how", "device"?}, for the panel
        self.current_pin = None     # the PIN in clear, known only to this run and only once made here (_new_pin); never saved
        self._pin_shows = {}        # device id -> when (monotonic) it was given the PIN, within PIN_SHOW_WINDOW
        self.recovery_uses = {}         # device id -> codes left, for each recovery code redeemed and not yet journaled (D81)
        self._prune_idle()
        with settings.lock:                 # at load: the section is written as what it means (controller_setting)
            if "controller_code" in settings.data and settings.data["controller_code"] != controller_setting(settings.data["controller_code"]):
                settings.data["controller_code"] = controller_setting(settings.data["controller_code"])
                settings.save()
        if rotate_on_start or not settings.data["auth"].get("pin_hash"):
            self._new_pin()

    # --- PIN -----------------------------------------------------------
    def _new_pin(self, pin=None):
        """Make (or set) the PIN. One drawn here never equals a live join code or the code shown from a controller
        (D174): a 6 digit secret then means one thing. Call with `_pair_lock` held where codes may be live."""
        while pin is None:
            pin = generate_pin()
            if self._code_taken(pin):
                pin = None
        salt = secrets.token_bytes(16)
        with self.settings.lock:
            self.settings.data["auth"] = {"pin_hash": _scrypt(pin, salt).hex(), "pin_salt": salt.hex()}
            self.settings.save()
        self.current_pin = pin  # only known in memory until shown; not stored in clear
        return pin

    def set_pin(self, pin):
        """A PIN of the caller's choosing (the tests; a 4 digit one stands for a PIN an older release made)."""
        if not pin_shape(pin):
            raise AuthError("PIN must be %d digits" % PIN_LENGTH)
        with self._pair_lock:
            if self._code_taken(pin):
                raise AuthError("that PIN is a code that is in use now")
            return self._new_pin(pin)

    def _code_taken(self, digits):
        """Whether `digits` is a live join code or the code shown from a controller. Call with `_pair_lock` held."""
        return digits in self._joins or bool(self._controller and self._controller["code"] == digits)

    def _is_pin(self, digits):
        """Whether `digits` is the PIN: a new code must not be (D174). The PIN in clear when this run made it; else
        its hash (one scrypt, only for a run that did not make the PIN). Call with `_pair_lock` held."""
        if self.current_pin is not None:
            return hmac.compare_digest(self.current_pin, digits)
        return len(digits) in PIN_LENGTHS and self._check_pin(digits)

    def clear_lockout(self):
        """Lift a lockout someone provoked by guessing, without changing the PIN (guests are waiting at the door)."""
        with self._pair_lock:
            self._fails.clear()
            self._global_fails = []
            self._locked_until.clear()

    def rotate_pin(self):
        """New PIN (PIN_LENGTH digits). A paired owner uses this to get past a lockout someone else provoked."""
        with self._pair_lock, self.settings.lock:        # the order pair() takes them in
            self._fails.clear()
            self._global_fails = []
            self._locked_until.clear()
            return self._new_pin()

    def show_pin(self, device_id):
        """The PIN in clear for a paired full-access device (the API checks the role), or None when this run does
        not know it: a panel that started without making a new one has only the hash (D77). Counted per device
        whether it is known or not, so asking says nothing by its timing: after PIN_SHOWS in PIN_SHOW_WINDOW it
        raises AuthError with `retry_after`. The caller writes the journal line; this never logs the PIN."""
        with self._pair_lock:
            t = self._clock()
            shows = [x for x in self._pin_shows.get(device_id, []) if t - x < PIN_SHOW_WINDOW]
            if len(shows) >= PIN_SHOWS:
                raise AuthError("the PIN was shown %d times in the last %d minutes; wait a little"
                                % (PIN_SHOWS, int(PIN_SHOW_WINDOW // 60)), retry_after=int(PIN_SHOW_WINDOW - (t - shows[0])) + 1)
            self._pin_shows[device_id] = shows + [t]
            return self.current_pin

    def _check_pin(self, pin):
        auth = self.settings.data["auth"]
        expected = bytes.fromhex(auth["pin_hash"])
        given = _scrypt(pin if isinstance(pin, str) else "", bytes.fromhex(auth["pin_salt"]))
        return hmac.compare_digest(expected, given)

    # --- throttling ----------------------------------------------------
    def _locked(self, client):
        t = self._clock()
        for key in (client, "*"):
            until = self._locked_until.get(key, 0)
            if until > t:
                return until - t
        return 0

    def _record_fail(self, client):
        t = self._clock()
        fails = [x for x in self._fails.get(client, []) if t - x < PER_CLIENT_WINDOW] + [t]
        self._fails[client] = fails
        if len(fails) >= PER_CLIENT_FAILS:
            self._locked_until[client] = t + LOCKOUT_SECONDS
            self._fails[client] = []
        self._global_fails = [x for x in self._global_fails if t - x < GLOBAL_WINDOW] + [t]
        if len(self._global_fails) >= GLOBAL_FAILS:
            self._locked_until["*"] = t + LOCKOUT_SECONDS * 5
            self._global_fails = []

    # --- pairing and tokens --------------------------------------------
    def pair(self, pin, name, client="?", pin_here=True):
        """Pair with the box's PIN (full access) or a join code (guest or presenter). A wrong try counts against the
        same throttle either way, once, whatever its length. `pin_here` False: this connection may not take the PIN
        (plain http while owner access is https-only, D79). A 6 digit secret cannot be told from a code before it is
        here, so the right PIN on such a connection is refused AND replaced at once, under the same lock (D174):
        whoever listened has a dead PIN. Raises PinNotHere then."""
        with self._pair_lock:
            wait = self._locked(client)
            if wait:
                raise AuthError("too many attempts", retry_after=int(wait) + 1)
            given = pin if isinstance(pin, str) else ""
            if len(given) == JOIN_LENGTH and given.isascii() and given.isdigit():
                role = self._match_controller(given)     # the code shown from a controller, if this is it (D61)
                if role:          # as for a join code: no guess is counted, and the failure count is not reset
                    # The device first, the code second: if the device cannot be added (the list filled up this
                    # instant, the settings could not be saved) the code is still good and still on the display.
                    # Two requests with the same code cannot both get here: this runs under `_pair_lock`.
                    token, device = self._add_device(name, role, via="controller", chosen=role == "live")
                    self._end_controller("used")
                    self.controller_last["device"] = device["name"]
                    return token, device
                role = self._use_join(given)      # TooManyDevices: the code is right, is not used up, and no guess is counted
                if role:          # the failure count is NOT reset: a real code must not buy more PIN guesses
                    return self._add_device(name, role, via="code")
                # the Owner PIN has 6 digits too (D174): no code matched, so it may be the PIN. Still one guess.
                if not self._check_pin(given):
                    self._record_fail(client)
                    raise AuthError("wrong or expired code")
                return self._pin_ok(name, client, pin_here)
            code = normalise_recovery(given)
            if code is not None:              # a recovery code (D81): burnt and the device added in one save
                result = self._use_recovery(code, name, client)
                if result is None:            # a wrong or used code, or no set at all: the same words, the same cost
                    self._record_fail(client)
                    raise AuthError("wrong or used recovery code")
                return result
            if not pin_shape(given) or not self._check_pin(given):     # (a 4 digit PIN of an older release; anything else is wrong)
                self._record_fail(client)
                raise AuthError("wrong PIN")
            return self._pin_ok(name, client, pin_here)

    def _pin_ok(self, name, client, pin_here):
        """The PIN was right. Call with `_pair_lock` held."""
        if not pin_here:
            self._new_pin()             # it crossed the network in the clear: dead before anyone else can try it
            raise PinNotHere("the PIN pairs an owner over the secure connection only; it crossed the network in the "
                             "clear, so the node made a new one")
        self._fails.pop(client, None)
        return self._add_device(name, "full")

    # --- recovery codes and the stick (D81) ------------------------------
    def _recovery(self):
        """The `recovery` section as a dict (a missing or damaged one counts as empty). Read under settings.lock."""
        r = self.settings.data.get("recovery")
        return r if isinstance(r, dict) else {}

    def _codes(self):
        """The set in the settings as (salt bytes, [hash bytes]) or None; anything malformed counts as no set."""
        c = self._recovery().get("codes")
        try:
            if not isinstance(c, dict) or not isinstance(c.get("hashes"), list):
                return None
            return bytes.fromhex(c["salt"]), [bytes.fromhex(h) for h in c["hashes"]]
        except (TypeError, ValueError, KeyError):
            return None

    def make_recovery_codes(self, by="owner"):
        """A new set in the place of any old one. Returns the codes in clear, once; nothing else ever does."""
        codes = [generate_recovery_code() for _ in range(RECOVERY_COUNT)]
        salt = secrets.token_bytes(16)
        with self._pair_lock, self.settings.lock:
            r = dict(self._recovery())
            r["codes"] = {"salt": salt.hex(), "hashes": [_scrypt(c, salt).hex() for c in codes],
                          "made": int(self._now()), "by": str(by or "owner")[:40], "count": RECOVERY_COUNT}
            self.settings.data["recovery"] = r
            self.settings.save()
        return [format_recovery_code(c) for c in codes]

    def cancel_recovery_codes(self):
        """Remove the set. True when there was one."""
        with self._pair_lock, self.settings.lock:
            r = dict(self._recovery())
            had = r.pop("codes", None) is not None
            if had:
                self.settings.data["recovery"] = r
                self.settings.save()
            return had

    def recovery_status(self):
        """What an owner may know: how many codes are left, when and by whom the set was made, the stick switch and
        the last events. Never a hash, never a salt."""
        with self.settings.lock:
            r = self._recovery()
            c = r.get("codes") if isinstance(r.get("codes"), dict) else None
            codes = ({"left": len(c.get("hashes") or []), "count": c.get("count", RECOVERY_COUNT),
                      "made": c.get("made"), "by": c.get("by")} if c else None)
            log = r.get("log") if isinstance(r.get("log"), list) else []        # a file a person edited
            return {"codes": codes, "usb": self.usb_enabled(), "log": [e for e in log if isinstance(e, dict)][-RECOVERY_LOG:]}

    def usb_enabled(self):
        """The stick way: on unless the switch is exactly false (a missing key is on, by decision)."""
        return self._recovery().get("usb") is not False

    def set_usb(self, on):
        with self.settings.lock:
            r = dict(self._recovery())
            r["usb"] = bool(on)
            self.settings.data["recovery"] = r
            self.settings.save()

    def recovery_event(self, kind, name=None, **extra):
        """Keep an event for the owners (no secret in it): the last RECOVERY_LOG. Saves."""
        with self.settings.lock:
            r = dict(self._recovery())
            event = dict({"t": int(self._now()), "kind": kind}, **extra)
            if name is not None:
                event["name"] = str(name)[:40]
            log = r.get("log") if isinstance(r.get("log"), list) else []
            r["log"] = (log + [event])[-RECOVERY_LOG:]
            self.settings.data["recovery"] = r
            self.settings.save()
            return event

    def mark_via(self, device_id, via):
        """Write down, after the fact, how a device came in: "stick" for one paired with the PIN shown for a recovery
        stick (D81), which pair() cannot know. True when the device was found."""
        with self.settings.lock:
            for d in self.settings.data["devices"]:
                if d["id"] == device_id:
                    d["via"] = via
                    self.settings.save()
                    return True
        return False

    def last_recovery_event(self, kind):
        """The newest event of `kind` in the recovery log, or None."""
        with self.settings.lock:
            log = self._recovery().get("log")
            events = [e for e in (log if isinstance(log, list) else []) if isinstance(e, dict) and e.get("kind") == kind]
            return dict(events[-1]) if events else None

    def _use_recovery(self, code, name, client):
        """(token, device) when `code` is one of the set, burning it, else None. Call with `_pair_lock` held.
        One scrypt whether a set exists or not; every hash compared. The hash goes and the device comes in one save
        (inside _add_device); if the device cannot be added the hash is put back and the code is still good."""
        found = self._codes()
        salt, hashes = found if found else (_NO_SET_SALT, [])
        given = _scrypt(code, salt)
        hit = None
        for i, h in enumerate(hashes):
            if hmac.compare_digest(h, given):
                hit = i
        if hit is None:
            return None
        self._prune_idle()
        with self.settings.lock:
            r = self.settings.data["recovery"]
            burnt = r["codes"]["hashes"].pop(hit)
            left = len(r["codes"]["hashes"])
            log = r.get("log") if isinstance(r.get("log"), list) else []
            r["log"] = (log + [{"t": int(self._now()), "kind": "code", "name": str(name or "device")[:40], "left": left,
                                "client": str(client)}])[-RECOVERY_LOG:]
            try:
                token, device = self._add_device(name, "full", via="recovery")     # the one save
            except Exception:
                r["codes"]["hashes"].insert(hit, burnt)
                r["log"] = log
                raise
        self.recovery_uses[device["id"]] = left    # for the API's journal line (never the code); per device, so two at once both get theirs
        self._fails.pop(client, None)
        return token, device

    # --- join codes ----------------------------------------------------
    def _prune_joins(self):
        t = self._clock()
        for code in [c for c, j in self._joins.items() if j["expires"] <= t or j["uses"] <= 0]:
            del self._joins[code]

    def _use_join(self, given):
        """The role of an active join code that matches `given` (and use it up once), else None. Compares every
        active code in constant time, so timing does not say which digits were right."""
        self._prune_joins()
        found = None
        for code, j in self._joins.items():
            if hmac.compare_digest(code, given):
                found = code
        if found is None:
            return None
        self._prune_idle()
        if not self._room_for(self._joins[found]["role"]):
            raise TooManyDevices(self.FULL_TEXT)
        self._joins[found]["uses"] -= 1
        role = self._joins[found]["role"]
        self._prune_joins()
        return role

    def create_join(self, role, minutes=JOIN_DEFAULT_MINUTES, uses=JOIN_DEFAULT_USES, by="owner", replace=True, check=None):
        """A new join code for `role` (view or live). Raises AuthError on bad input or too many codes. `by` says who
        made it ("owner": a full-access device; "presenter"), for the panel to show. With `replace` False an active
        code for the role is left alone and JoinExists is raised. A presenter's codes are counted: JoinLimit after
        PRESENTER_CODES_PER_HOUR in an hour. `check`: asked under the lock before anything is changed; if it says
        no (the asking device was removed meanwhile), NotPaired is raised and the active code stays."""
        if role not in JOIN_ROLES:
            raise AuthError("a join code is for view (guest) or live (presenter) access")
        if by not in JOIN_MAKERS:
            raise AuthError("unknown maker")
        for name, v, lo, hi in (("minutes", minutes, JOIN_MIN_MINUTES, JOIN_MAX_MINUTES), ("uses", uses, 1, JOIN_MAX_USES)):
            if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
                raise AuthError("%s must be a whole number from %d to %d" % (name, lo, hi))
        with self._pair_lock:
            self._prune_joins()
            same = [c for c, j in self._joins.items() if j["role"] == role]
            if same and not replace:
                raise JoinExists("a code for that access is already active")
            if check is not None and not check():
                raise NotPaired("this device is no longer paired")
            if by == "presenter":
                t = self._clock()
                self._presenter_made = [x for x in self._presenter_made if t - x < 3600.0]
                if len(self._presenter_made) >= PRESENTER_CODES_PER_HOUR:
                    wait = int(3600.0 - (t - self._presenter_made[0])) + 1
                    raise JoinLimit("%d guest codes were made in the last hour, which is the most an operator may; "
                                    "use the code that is active, wait %d minutes, or ask the owner"
                                    % (PRESENTER_CODES_PER_HOUR, -(-wait // 60)), retry_after=wait)
            for c in same:                      # one live code per role: a new one replaces the old
                del self._joins[c]
            if len(self._joins) >= MAX_JOINS:
                raise AuthError("too many join codes; cancel one first")
            while True:
                code = "%0*d" % (JOIN_LENGTH, secrets.randbelow(10 ** JOIN_LENGTH))
                if not self._code_taken(code) and not self._is_pin(code):     # (never the PIN, D174)
                    break
            self._joins[code] = {"role": role, "expires": self._clock() + minutes * 60, "uses": uses, "by": by}
            if by == "presenter":
                self._presenter_made.append(self._clock())
            return code

    def list_joins(self):
        with self._pair_lock:
            self._prune_joins()
            t = self._clock()
            return [{"code": c, "role": j["role"], "seconds_left": max(0, int(j["expires"] - t)), "uses_left": j["uses"], "by": j["by"]}
                    for c, j in sorted(self._joins.items(), key=lambda kv: kv[1]["role"])]

    def cancel_join(self, code=None):
        """Cancel one code (or all if `code` is None). True if something was cancelled."""
        with self._pair_lock:
            if code is None:
                changed = bool(self._joins)
                self._joins.clear()
                return changed
            return self._joins.pop(code, None) is not None

    def cancel_join_role(self, role):
        """Cancel the code for `role`, whatever its digits are. True if there was one."""
        with self._pair_lock:
            self._prune_joins()
            found = [c for c, j in self._joins.items() if j["role"] == role]
            for c in found:
                del self._joins[c]
            return bool(found)

    # --- the code shown from a controller (D61) -------------------------
    def _controller_cfg(self):
        """(codes from a controller are on, the full-access kind is allowed), from the settings. Anything that is
        not exactly true counts as off: the file is one a person may have edited."""
        c = controller_setting(self.settings.data.get("controller_code"))
        return c["enabled"], c["owner"]

    def controller_role(self, kind):
        """The role a controller code of this kind pairs now: the owner kind an Owner; the join kind a Guest, or an
        Operator when the owner chose so (`controller_code.join`, D80)."""
        if kind == "join":
            return controller_setting(self.settings.data.get("controller_code")).get("join", "view")
        return CONTROLLER_KINDS[kind]

    def _end_controller(self, how):
        """Forget the active code and keep what became of it. Call with `_pair_lock` held."""
        c, self._controller = self._controller, None
        if c is not None:
            self.controller_last = {"kind": c["kind"], "shown": c["shown"], "ended": int(self._now()), "how": how}
        return c is not None

    def _prune_controller(self):
        """Call with `_pair_lock` held. A code that ran out goes, and so does one whose switch was turned off."""
        c = self._controller
        if c is None:
            return
        on, owner = self._controller_cfg()
        if c["expires"] <= self._clock():
            self._end_controller("expired")
        elif not on or (c["kind"] == "owner" and not owner):
            self._end_controller("switched off")
        elif c.get("role", CONTROLLER_KINDS[c["kind"]]) != self.controller_role(c["kind"]):
            self._end_controller("switched off")           # the owner changed what the join kind pairs: the code that says the other is over

    def _match_controller(self, given):
        """The role of the controller code if `given` is it, else None. It is NOT used up here: pair() ends it once
        the device is in the list. Call with `_pair_lock` held. The comparison is made even when no code is
        active, against digits nobody can type, so timing does not say whether one is."""
        self._prune_controller()
        c = self._controller
        if not hmac.compare_digest(c["code"] if c else "x" * JOIN_LENGTH, given) or c is None:
            return None
        role = c["role"]
        self._prune_idle()
        if not self._room_for(role, "controller"):
            raise TooManyDevices(self.FULL_TEXT)
        return role

    def pairing_locked(self):
        """Seconds for which nobody at all can pair (the lockout after GLOBAL_FAILS wrong guesses), else 0. For the
        display: a code shown from a controller is no use while this lasts. Reads only."""
        return max(0, int(self._locked_until.get("*", 0) - self._clock()))

    def create_controller_code(self, kind):
        """A new code of `kind` ("join" or "owner") in the place of any that is active. Only the controller code
        manager calls this (controllercode.py), for a hold on a MIDI controller; no API route does. Raises
        ControllerOff when the setting (or the owner kind's) is off, JoinLimit after CONTROLLER_PER_HOUR in an hour,
        TooManyDevices when a device of that role could not be added anyway. Returns nothing: the digits are read
        by the display alone (controller_digits)."""
        if kind not in CONTROLLER_KINDS:
            raise AuthError("a controller code is a join code or an owner code")
        with self._pair_lock:
            self._prune_controller()
            on, owner = self._controller_cfg()
            if not on or (kind == "owner" and not owner):
                raise ControllerOff("codes from a controller are switched off" if not on else
                                    "full access codes from a controller are switched off")
            t = self._clock()
            self._controller_made = [x for x in self._controller_made if t - x < 3600.0]
            if len(self._controller_made) >= CONTROLLER_PER_HOUR:
                raise JoinLimit("too many codes were shown from a controller in the last hour",
                                retry_after=int(3600.0 - (t - self._controller_made[0])) + 1)
            role = self.controller_role(kind)
            if not self._room_for(role, "controller"):
                raise TooManyDevices(self.FULL_TEXT)
            self._end_controller("replaced")
            while True:
                code = "%0*d" % (JOIN_LENGTH, secrets.randbelow(10 ** JOIN_LENGTH))
                if code not in self._joins and not self._is_pin(code):        # (never the PIN, D174)
                    break
            self._controller = {"code": code, "kind": kind, "role": role, "expires": t + CONTROLLER_SECONDS, "shown": int(self._now())}
            self._controller_made.append(t)

    def controller_digits(self):
        """(kind, digits, seconds left) of the active controller code, or None. For the box's own display only:
        nothing that answers a device may call this."""
        with self._pair_lock:
            self._prune_controller()
            c = self._controller
            return (c["kind"], c["code"], max(0, int(c["expires"] - self._clock()))) if c else None

    def controller_pairs(self):
        """The role the code on the display pairs, for the display's own words; None when there is none."""
        with self._pair_lock:
            return self._controller["role"] if self._controller else None

    def controller_status(self):
        """What a full-access device may know: whether a code is on the display, its kind, when it was shown and
        how long it still works, and what became of the one before. Never the digits."""
        with self._pair_lock:
            self._prune_controller()
            c, t, now = self._controller, self._clock(), int(self._now())
            made = [x for x in self._controller_made if t - x < 3600.0]
            last = dict(self.controller_last) if self.controller_last else None
            if last:                                # how long ago, by the box's own clock (a phone's may differ)
                last["ended_ago"] = max(0, now - last["ended"])
            return {"active": c is not None, "kind": c["kind"] if c else None, "shown": c["shown"] if c else None,
                    "shown_ago": max(0, now - c["shown"]) if c else None,
                    "seconds_left": max(0, int(c["expires"] - t)) if c else 0, "last": last,
                    "made_this_hour": len(made), "per_hour": CONTROLLER_PER_HOUR}

    def cancel_controller_code(self, how="cancelled"):
        """End the active controller code. True if there was one."""
        with self._pair_lock:
            self._prune_controller()
            return self._end_controller(how)

    def invite(self, name, role):
        if role not in ("view", "live"):
            raise AuthError("invites are for view or live access")
        return self._add_device(name, role)

    FULL_TEXT = ("too many devices are paired with this node; the owner removes some under Setup, People and codes, "
                 "and then this works")

    def _room_for(self, role, via=None):
        """Is there a place for one more device of `role`? Guests and presenters share MAX_DEVICES - FULL_RESERVED
        places; the rest can only be taken by full-access devices, so the PIN always pairs while fewer than
        FULL_RESERVED full-access devices exist, however many guests there are. Nothing is ever evicted to make room.
        A full-access device paired with a code from a controller (`via` "controller") is counted with the guests
        and presenters, when it is added and ever after: the reserved places are for the PIN (and what else a
        full-access device at the box makes), and they hold in whatever order devices were paired."""
        devices = self.settings.data["devices"]
        if role == "full" and via not in SHARED_VIA:
            return len(devices) < MAX_DEVICES
        shared = sum(1 for d in devices if d["role"] != "full" or d.get("via") in SHARED_VIA)
        if role == "full" and len(devices) >= MAX_DEVICES:     # (via a controller or another node) the list as a whole is full too
            return False
        return shared < MAX_DEVICES - FULL_RESERVED

    @staticmethod
    def _expires(device):
        """Does this device go when it is not used for GUEST_IDLE_DAYS: a guest that joined with a join code, and a
        presenter that joined with a code shown from a controller (anyone at the controller can make those, so
        they must not pile up). A presenter from a join code or a link, and every full-access device, stays."""
        return ((device.get("via") in ("code", "ask") and device["role"] == "view")
                or (device.get("via") == "controller" and device["role"] != "full"))

    def _idle(self, device, now):
        return self._expires(device) and now - device.get("seen", device["created"]) > GUEST_IDLE_DAYS * 86400

    def _prune_idle(self):
        """Drop the devices that joined with a guest code and were not used for GUEST_IDLE_DAYS. Run at start and
        whenever someone joins; such a device is also refused, and dropped, the moment it comes back."""
        now = int(self._now())
        with self.settings.lock:
            keep = [d for d in self.settings.data["devices"] if not self._idle(d, now)]
            if len(keep) != len(self.settings.data["devices"]):
                self.settings.data["devices"] = keep
                self.settings.save()

    def _add_device(self, name, role, via=None, chosen=False, extra=None):
        """`via`: "code" for a device that joined with a join code (kept in its record; a guest that joined so is
        the only kind that expires). `chosen`: an Operator from a controller's code, paired while the owner's
        setting said that code pairs an Operator (see role_of). `extra`: more keys of the record, in the same save."""
        token = secrets.token_urlsafe(24)
        device = {"id": secrets.token_hex(4), "name": clean_name(name), "role": role,
                  "token_hash": _token_hash(token), "created": int(self._now())}
        if via:
            device["via"] = via
        if chosen:
            device["join"] = "live"
        if extra:
            device.update(extra)
        with self.settings.lock:
            if not self._room_for(role, via):
                raise TooManyDevices(self.FULL_TEXT)
            self.settings.data["devices"].append(device)
            try:
                self.settings.save()
            except OSError:                 # not saved, so not paired: memory and disk must not disagree
                self.settings.data["devices"] = [d for d in self.settings.data["devices"] if d is not device]
                raise
        return token, self._public(device)

    def add_asked_device(self, name, role, by, secure=False):
        """A device an Owner let in after it asked to join (D175, mctl/asktojoin.py): the record of a pairing by code,
        with `via` "ask", `by` the name of the Owner device that answered, and `secure` when the request was made and
        its token is handed over on the secure connection (D79). The only caller is AskToJoin.answer, for an Owner's
        answer; nothing the asker sent decides the role. Returns (token, public record)."""
        if role not in ROLES:
            raise AuthError("a device is let in as view, live or full")
        extra = {"by": clean_name(by)}
        if secure:
            extra["secure"] = True
        with self._pair_lock:
            self._prune_idle()
            return self._add_device(name, role, via="ask", extra=extra)

    def add_node_device(self, name, role, node_id, device_id, allowed=None, lease=None):
        """A device carried here from another node (D132, design 4): the record of an ordinary device of this node (its own
        token, made over https, so `secure`), with `via` "node" and `from` {node, device}. The same device of the same
        node tapping Open again gets the SAME record with a new token (matched by the two ids); a record from a different
        device of that node is a new one, at most NODE_DEVICES_PER_SOURCE per source node. They count in the shared pool
        beside guests. `allowed()` is asked under the settings lock, at the moment the record is written, so a switch turned off
        while a hand-over was in flight is not undone. `lease` (mctl/lease.py): what the record keeps of the lease its home node
        gave (the handle and when that node last answered); it is stored with the record, so it survives a restart. Returns
        (token, public record)."""
        if role not in ("live", "full"):
            raise AuthError("only an Operator or an Owner is carried from another node")
        token = secrets.token_urlsafe(24)
        with self.settings.lock:
            if allowed is not None and not allowed():
                raise AuthError("this node does not take devices from other nodes")
            devices = self.settings.data["devices"]
            for d in devices:
                if d.get("via") == "node" and d.get("from") == {"node": node_id, "device": device_id}:
                    d["token_hash"], d["role"], d["name"], d["secure"] = _token_hash(token), role, clean_name(name), True
                    if lease is not None:
                        d["lease"] = dict(lease)
                    else:
                        d.pop("lease", None)
                    self.settings.save()
                    return token, self._public(d)
            if sum(1 for d in devices if d.get("via") == "node" and (d.get("from") or {}).get("node") == node_id) >= NODE_DEVICES_PER_SOURCE:
                raise TooManyDevices("this node already holds %d devices carried from that node; remove one under People first" % NODE_DEVICES_PER_SOURCE)
            device = {"id": secrets.token_hex(4), "name": clean_name(name), "role": role, "token_hash": _token_hash(token),
                      "created": int(self._now()), "via": "node", "secure": True, "from": {"node": node_id, "device": device_id}}
            if lease is not None:
                device["lease"] = dict(lease)
            if not self._room_for(role, "node"):
                raise TooManyDevices(self.FULL_TEXT)
            devices.append(device)
            try:
                self.settings.save()
            except OSError:
                self.settings.data["devices"] = [d for d in self.settings.data["devices"] if d is not device]
                raise
        return token, self._public(device)

    def revoke_node_devices(self, node_id=None):
        """Sign out every device carried from another node (from `node_id`, or from any). Returns how many went."""
        gone = []
        with self.settings.lock:
            keep = []
            for d in self.settings.data["devices"]:
                if d.get("via") == "node" and (node_id is None or (d.get("from") or {}).get("node") == node_id):
                    gone.append(d["id"])
                else:
                    keep.append(d)
            if gone:
                self.settings.data["devices"] = keep
                self.settings.save()
        for ident in gone:
            self._addresses.pop(ident, None)
            self._revoked(ident)
        return len(gone)

    # --- leases on carried devices (D132 slice 4b, mctl/lease.py) ---------------------------------
    def node_records(self):
        """Every device carried here from another node: {"id", "name", "role", "node", "device", "lease"} (a copy; the lease is
        None for a record made before leases). The token hash is not in it."""
        out = []
        for d in list(self.settings.data["devices"]):
            if d.get("via") == "node":
                src = d.get("from") if isinstance(d.get("from"), dict) else {}
                lease = d.get("lease")
                out.append({"id": d["id"], "name": d["name"], "role": d["role"], "node": src.get("node"), "device": src.get("device"),
                            "lease": dict(lease) if isinstance(lease, dict) else None})
        return out

    def update_node_device(self, device_id, role=None, lease=None):
        """Change a carried device's record: its lease, and its role, which can only go DOWN (a carried role is never raised).
        One save. Returns True when the record is there."""
        with self.settings.lock:
            for d in self.settings.data["devices"]:
                if d["id"] == device_id and d.get("via") == "node":
                    if role is not None and role in ROLES and ROLES[role] < ROLES.get(d["role"], 0):
                        d["role"] = role
                    if lease is not None:
                        d["lease"] = dict(lease)
                    self.settings.save()
                    return True
        return False

    def apply_node_updates(self, changes):
        """Several changes to carried devices in ONE save. Each change is {"id", "h", "role", "stamp"}: `h` is the lease handle the
        caller read the record with; the change is skipped when the record now has another one (the device opened the node again
        while the check ran, and its fresh lease must not be undone). `role` only ever goes down. `stamp` is merged into the
        lease (the handle stays). Returns {id: True if the role was lowered} for the changes that were applied."""
        done = {}
        with self.settings.lock:
            for ch in changes:
                for d in self.settings.data["devices"]:
                    if d["id"] != ch["id"] or d.get("via") != "node":
                        continue
                    if "h" in ch and (d.get("lease") or {}).get("h") != ch["h"]:
                        break
                    lowered = False
                    role = ch.get("role")
                    if role is not None and role in ROLES and ROLES[role] < ROLES.get(d["role"], 0):
                        d["role"], lowered = role, True
                    if ch.get("stamp") is not None:
                        lease = dict(d.get("lease") or {})
                        lease.update(ch["stamp"])
                        d["lease"] = lease
                    done[d["id"]] = lowered
                    break
            if done:
                self.settings.save()
        return done

    def revoke_node_if(self, device_id, handle):
        """Sign out a carried device, but only if its lease handle is still `handle` (None: it has none). Returns True if it went."""
        with self.settings.lock:
            keep = [d for d in self.settings.data["devices"]
                    if not (d["id"] == device_id and d.get("via") == "node" and (d.get("lease") or {}).get("h") == handle)]
            if len(keep) == len(self.settings.data["devices"]):
                return False
            self.settings.data["devices"] = keep
            self.settings.save()
        self._addresses.pop(device_id, None)
        self._revoked(device_id)
        return True

    def lend(self, device_id, node_id, handle_hash):
        """Node A kept a lease for this device on that node (the hash of the handle it gave; one per device and node, a new one
        replaces the old). Stored with the record. Returns False when no device of this node (paired by the PIN or a recovery
        code) has that id."""
        with self.settings.lock:
            for d in self.settings.data["devices"]:
                if d["id"] == device_id and d.get("via") in (None, "recovery"):
                    lent = [e for e in d.get("lent", []) if isinstance(e, dict) and e.get("n") != node_id]
                    lent.append({"n": node_id, "h": handle_hash})
                    d["lent"] = lent[-MAX_LENT:]
                    self.settings.save()
                    return True
        return False

    def lent_lookup(self, handle_hash, node_id):
        """The device (as `device` gives it) that was lent to that node under that handle hash, or None."""
        for d in list(self.settings.data["devices"]):
            for e in d.get("lent", []) if isinstance(d.get("lent"), list) else []:
                if isinstance(e, dict) and e.get("n") == node_id and isinstance(e.get("h"), str) and hmac.compare_digest(e["h"], handle_hash):
                    out = self._public(d)
                    out["secure"] = d.get("secure") is True
                    return out
        return None

    on_lent_gone = None     # called with the set of node ids a removed device had been lent to (pokes them, mctl/lease.py)

    def _lent_gone(self, nodes):
        if nodes and self.on_lent_gone:
            try:
                self.on_lent_gone(set(nodes))
            except Exception:
                pass

    @staticmethod
    def _lent_nodes(devices):
        return {e.get("n") for d in devices for e in (d.get("lent") if isinstance(d.get("lent"), list) else []) if isinstance(e, dict) and e.get("n")}

    def device(self, device_id):
        """The stored record of a device (a copy with its role as role_of gives it, and whether it was made over https), or None.
        For the checks that ask again whether a device is still paired and still what it was."""
        for d in list(self.settings.data["devices"]):
            if d["id"] == device_id:
                out = self._public(d)
                out["secure"] = d.get("secure") is True
                return out
        return None

    def authenticate(self, token, client=None):
        """The paired device of this token, or None. With `client` (the connection's own address) the device's last
        address is remembered, in memory only, for the OSC rule "a sender must be a paired device" (D78)."""
        if not isinstance(token, str) or not token:
            return None
        h = _token_hash(token)
        found = None
        for d in list(self.settings.data["devices"]):
            if hmac.compare_digest(d["token_hash"], h):
                found = d
        if found:
            now = int(self._now())
            if self._idle(found, now):                 # a guest code's device, unused for too long: gone
                self.revoke(found["id"])
                return None
            self.last_seen[found["id"]] = now
            if client is not None:
                self._addresses[found["id"]] = (str(client), self._clock())
            if self._expires(found) and now - found.get("seen", found["created"]) >= SEEN_EVERY:
                with self.settings.lock:               # written down once a day at most, so its idle time survives a restart
                    found["seen"] = now
                    self.settings.save()
            return self._public(found)
        return None

    def paired_addresses(self, seconds, roles=("full",)):
        """The addresses from which a device that is paired NOW, with one of `roles` NOW, asked within `seconds`.
        A revoked, reset or expired device is not in the list of devices, so its address stops counting at once."""
        t, out, live = self._clock(), set(), set()
        for d in list(self.settings.data["devices"]):
            live.add(d["id"])
            seen = self._addresses.get(d["id"])
            if seen and self.role_of(d) in roles and t - seen[1] <= seconds:       # (role_of: a presenter paired from a controller is a Guest, D80)
                out.add(seen[0])
        for gone in [k for k in list(self._addresses) if k not in live]:
            self._addresses.pop(gone, None)
        return out

    def forget_address(self, device_id=None):
        """Forget where one device (or every device) last asked from: it must open the panel again to count."""
        if device_id is None:
            self._addresses.clear()
        else:
            self._addresses.pop(device_id, None)

    on_revoke = None        # called with the id of a removed device, or None when all went (the presence list, D126)

    def _revoked(self, ident):
        if self.on_revoke:
            try:
                self.on_revoke(ident)
            except Exception:
                pass

    def revoke(self, device_id):
        self._addresses.pop(device_id, None)
        self._revoked(device_id)
        with self.settings.lock:
            before = len(self.settings.data["devices"])
            lent = self._lent_nodes([d for d in self.settings.data["devices"] if d["id"] == device_id])
            self.settings.data["devices"] = [d for d in self.settings.data["devices"] if d["id"] != device_id]
            changed = len(self.settings.data["devices"]) != before
            if changed:
                self.settings.save()
        if changed:
            self._lent_gone(lent)           # the nodes it was lent to are told, after it is gone here
        return changed

    def revoke_all(self):
        self._revoked(None)
        with self.settings.lock:
            lent = self._lent_nodes(self.settings.data["devices"])
            self.settings.data["devices"] = []
            self.settings.save()
        self._lent_gone(lent)

    def list_devices(self):
        return [dict(self._public(d), last_seen=self.last_seen.get(d["id"])) for d in self.settings.data["devices"]]

    @staticmethod
    def role_of(device):
        """The role a stored device has. One rule beside the record (D80, the owner on 2026-10-10: "Old presenters are
        moved up to Guests"): a `live` device paired with a controller's code is a Guest, unless it was paired while
        the owner's setting said that code pairs an Operator (the record then has "join": "live"). Before D80 anyone
        at the controller could make such a presenter with no owner there. The record is not rewritten: an older
        release reads the same file and gives the device what it had."""
        if device["role"] == "live" and device.get("via") == "controller" and device.get("join") != "live":
            return "view"
        return device["role"]

    @staticmethod
    def _public(device):
        out = {k: device[k] for k in ("id", "name", "role", "created")}
        out["role"] = Auth.role_of(device)
        if device.get("via"):               # how it came in ("code", "controller", "recovery", "stick", "ask"): owners read it on People and codes
            out["via"] = device["via"]
        if device.get("via") == "ask" and isinstance(device.get("by"), str):     # the Owner device that let it in (D175)
            out["by"] = device["by"]
        return out

    @staticmethod
    def allows(device, needed):
        return bool(device) and ROLES[device["role"]] >= ROLES[needed]
