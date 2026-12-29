# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Transitions between clips that blend two pictures: the crossfade, the wipes and the slides (D71).

On mctl-render with two video layers (D98) the crossfade is not done here: Api.play hands it to the renderer
(Player.play with `fade`), which mixes both moving pictures itself once a vblank; since D111 the wipes and the slides
go the same way (`style`, where the renderer's `moves` says so), with the edge where class Move below has it. Everything
below is classic mpv's transitions, and mctl-render's out of a generator or a live input, or from before D111.

The player shows one picture at a time, so the outgoing picture cannot go on moving under the incoming one. What
is built: a still of the SCREEN as it is at the moment of the play is laid over everything as the player's own
overlay, the new clip starts under it, and from the new clip's first frame the still is made more transparent step
by step until it is gone. The outgoing picture therefore stands still for the length of the transition.

Why the still is an overlay and not a texture in a shader (settled by experiment on a real mpv in CI, on the
throwaway branch transitions-spike; the numbers are in D71):
* A shader has no clock it can start. mpv's `frame` number never starts again (not at a new file, a seek, a new
  shader text or a new buffer format), nothing outside the shader can read it, and it stands still over a still
  picture and a frozen clip. Progress could only come as a new text at every step, and a new text is drawn 0.05 to
  0.37 seconds after it was asked for on a Pi 4 (measured for the effects): three to five steps a second.
* No screenshot gives the picture with the effect in it and without the mapping: the "video" kind runs the shader
  at OUTPUT too, and holds the brightness. Fed in before the mapping it would be warped twice and dimmed twice.
* A shader only draws where the new clip's picture is. A still of another shape would be squeezed into it.
The still of the window is the screen itself: the effect, the mapping, the opacity, the size and the logo are in
it once, it is drawn after all of them, and it covers the whole screen whatever the new clip's shape.

What that costs, and the rules that follow:
* The player's brightness does not reach an overlay, so Blackout, a fade and a change of opacity END the
  transition at once (the still goes, the new clip is there). So does Stop, and any other way of playing.
* Every step sends the whole still again with its new transparency (bytes.translate, a file, one command). The
  steps are paced against the clock: a slow box makes fewer steps, never a longer transition.
* The outgoing clip is frozen before the still is taken: the still takes time (on a Pi 4 a screenshot of a
  2560 x 1440 screen took about 0.7 seconds), and a clip that played on meanwhile would jump back to the still.
* A screen larger than MAX_PIXELS, a player that is too slow to take the still or to make MIN_RATE steps a
  second, a clip that drops more than MAX_DROPS frames a second under the steps: the box uses the dip to black
  from then on, and says so in `GET /api/status` (mix.fallback) and under the panel's picker, until the transition
  is chosen again (the panel's "Try again" does that) or RETRY seconds have passed, when it tries again by itself.
  A still that is not of the size asked for is a cut that once; SLOW_IN_A_ROW of them in a row and the box gives up (`WrongSize`).
  "Too slow to take the still" is SLOW_IN_A_ROW stills in a row over SLOW seconds each, or one still that took
  over HOPELESS seconds: a single slow still (a preview snapshot at the same moment, a heavy
  decode, a busy card) is used, and the blend starts late that once. The still's time is the screenshot and its
  reading alone (`last.still_ms`); the questions before it and the freeze are in `last.hold_ms`.
  While an access code is on the display it dips as well (the code's pixels would go into the still).
* The player draws no overlay with nothing to draw on, so a transition needs something playing.

Smaller and quicker where the player can scale an overlay (D89; mpv 0.38 on draws one at a size of its own, given
as `dw` and `dh`; asked once per player process, and a player that refuses gets everything above as it was):
* The still is of the clip at its own size ("video") when that is smaller than the screen and is what the screen
  shows: no mapping, no generator, the picture not turned, moved or enlarged past the screen, and nothing of the
  panel's drawn over it (the logo or the masks, overlay 10). The effect, a flip and the brightness are in such a still; the
  bars beside a clip of another shape are not, so there the new clip shows at once. It is laid over the clip's
  place on the screen (`osd-dimensions`). Otherwise it is of the window, as before. The player's screenshot of the
  clip costs less than one of the window (it does not read the screen back; see D89 for the Pi's figures).
* A large still is read at half its width and height (`read_still`'s `half`) and drawn at its full size, so a step
  of the crossfade scales and sends a quarter of the bytes; a wipe's or a slide's part is scaled the same way, its
  edge moving in steps of two pixels on the screen.

Rollback: an older release knows "cut" and "dip" only and refuses any other value when the transition or its
duration is saved or a settings file is imported. So the settings keep `transition: "dip"` and name the newer
transition beside it in `style`, a key older code never reads. It stays in the file there, unread, until
somebody saves the transition or its duration or imports a settings file, which writes `mix` without it.

A wipe or a slide (class Move) is the same still, of which a smaller and smaller part is drawn: no byte of it is
changed, so a step costs the panel one command and the player a copy of the part that is still to be seen.
"""
import json
import os
import re
import struct
import threading
import time
import zlib

from . import locks, paths
from .player import PlayerError

OLD = ("cut", "dip")            # what every release knows
WIPES = ("wipe-from-left", "wipe-from-right", "wipe-from-top", "wipe-from-bottom")      # where the new picture comes in from
SLIDES = ("slide-left", "slide-right", "slide-up", "slide-down")                         # where the old picture leaves to
STYLES = ("crossfade",) + WIPES + SLIDES        # kept in mix.style, with mix.transition "dip" beside it for an older release
NAMES = OLD + STYLES
OVERLAY_ID = 63                 # the last one: nothing of the panel's is drawn over the still
MAX_PIXELS = 2560 * 1440        # of the screen; above it the box dips (a step would send more than 14 MB)
SLOW = 1.0                      # seconds a still may take: the player's screenshot and its reading, and nothing else
SLOW_IN_A_ROW = 2               # that many slow stills one after the other, and the box gives up (one slow one is just used)
HOPELESS = 3.0                  # seconds: one still that slow and the box gives up at once, whatever the duration asked for
RETRY = 300.0                   # seconds after giving up until the box tries again by itself
MIN_RATE = 5.0                  # steps a second a transition must manage, or the box gives up on crossfades
MAX_DROPS = 5.0                 # frames a second the clip under it may drop meanwhile, or the box gives up on crossfades
STEPS = 20.0                    # steps a second asked for by a crossfade (the Fader's rate)
MOVES = 30.0                    # and by a wipe or a slide: a step of theirs rewrites nothing, and an edge that jumps shows
FIRST_FRAME = 10.0              # seconds to wait for the new clip's first frame under the still (a stream that does not come)
POLL = 0.03
LATE = 5.0                      # seconds after a command the player did not answer, when the still is taken off once more
# Where the player can draw an overlay at a size of its own (mpv 0.38 on, D89), a large still is read at half its
# width and height and drawn at its full size: a quarter of the bytes at every step. A still of the window is halved
# above HALF_WINDOW pixels (on a smaller screen the steps are cheap and the detail is worth more), any still above
# HALF_ANY.
HALF_WINDOW = 1280 * 720
HALF_ANY = 1920 * 1080
MISSES = 2                      # stills of the clip in a row not of the clip's size or shape, and the player gets stills of the window
STILL_NAME = r"transition-\d+\.(?:png|bgra)(?:\.tmp)?"
FROZEN_FILE = "transition-frozen.json"       # D112: what a hold froze, for a panel that starts after this one died
FROZEN_NAME = r"transition-frozen\.json(?:\.tmp)?"


def named(mix):
    """The transition these Mix settings ask for: one of NAMES. A value nobody knows is a cut, as it always was."""
    mix = mix if isinstance(mix, dict) else {}
    if mix.get("style") in STYLES:
        return mix["style"]
    return mix["transition"] if mix.get("transition") in OLD else "cut"


def stored(name, duration):
    """The Mix settings for a transition, in the form an older release can read (see the top of this file)."""
    if name in STYLES:
        return {"transition": "dip", "style": name, "duration": float(duration)}
    return {"transition": name, "duration": float(duration)}


class StillError(Exception):
    pass


class WrongSize(StillError):
    """This still is not of the size asked for. One says nothing of how the box copes: a cut this once. SLOW_IN_A_ROW
    in a row, as for slow stills, and the box gives up, since every play would freeze the clip for nothing."""


class Gone(Exception):
    """The player a still was given to is not there any more (it stopped, or it is another process)."""


def read_still(path, size, half=None, within=False):
    """The pixels of the player's screenshot at `path` as premultiplied BGRA, opaque: (width, height, bytearray).
    The file must be what Player.still writes: an 8-bit PNG of exactly `size` whose rows are plain bytes (no row
    filter), so that reading it is a few copies and no arithmetic in Python. Anything else is refused with a
    StillError, a file cut short anywhere too, and no more is unpacked than such a picture holds. With `within`
    the picture may be any size that fits in `size` (a still of the clip at its own size, D89).

    `half`: a picture of more than that many pixels comes out at half its width and height (every other pixel of
    every other row, rounded up; the width and height returned are the halved ones). Picked by slicing whole rows,
    as the rest is: no loop over pixels in Python. The player draws it at its full size again (D89).

    Memory: the file goes before its rows are unpacked, and the packed rows go before the result is made.
    Measured with tracemalloc: at most 2.3 times the picture's own bytes, which is about 34 MB for a 2560 x 1440
    screen (the picture is 14.7), where the first version held about five times the picture.

    Time, measured on a Pi 4 at 2560 x 1440 on 2026-10-09: the player's own screenshot took 0.6 seconds and this
    function 1.3, of which a second went into unpacking the file piece by piece; the box gave up on crossfades
    at once. Unpacking in one call and stepping through plain bytes took 0.13 seconds in a trial beside the
    panel. The player's 0.6 seconds are the freeze the audience sees before a blend, and they stay.
    """
    try:
        with open(path, "rb") as f:
            data = f.read(size[0] * size[1] * 4 + size[1] + (1 << 20))
    except OSError as e:
        raise StillError("the still could not be read: %s" % e)
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise StillError("the still is not a PNG")
    view = memoryview(data)
    pos, w, h, bpp = 8, 0, 0, 0
    parts = []
    try:
        while pos + 8 <= len(data):
            n, kind = struct.unpack(">I4s", view[pos:pos + 8])
            if kind == b"IHDR":
                w, h, depth, ctype = struct.unpack(">IIBB", view[pos + 8:pos + 18])
                bpp = {2: 3, 6: 4}.get(ctype, 0) if depth == 8 else 0
                fits = 0 < w <= size[0] and 0 < h <= size[1] if within else (w, h) == tuple(size)
                if not fits or not bpp:
                    raise WrongSize("the still is not an 8-bit picture of the screen's size")
            elif kind == b"IDAT":
                if not bpp:
                    raise StillError("the still has no header")
                parts.append(view[pos + 8:pos + 8 + n])
            pos += 12 + n
        packed = b"".join(parts)
    except struct.error as e:
        raise StillError("the still is damaged: %s" % e)
    finally:
        del parts
        view.release()
    del data
    if not bpp:
        raise StillError("the still has no header")
    stride = w * bpp + 1
    # Unpacked in one call with one bound. A call for each piece of the file, each with the bound, took a second
    # on a Pi 4 for a 2560 x 1440 screen (the player writes some 2700 pieces of 4 KB, and every call made room for
    # the whole picture); this takes a twentieth of that.
    unpacker = zlib.decompressobj()
    try:
        raw = unpacker.decompress(packed, stride * h + 1)
    except zlib.error as e:
        raise StillError("the still is damaged: %s" % e)
    if unpacker.unconsumed_tail or len(raw) > stride * h:
        raise StillError("the still holds more than a screen")
    del packed, unpacker
    if len(raw) != stride * h or raw[0::stride].count(0) != h:
        raise StillError("the still's rows are not plain bytes")
    # Row by row on plain bytes: a step through bytes is a copy in C, the same step through a view was four times
    # slower on a Pi 4. The alpha is there from the start. Halved: every other row, and in it every other pixel.
    every = 2 if half is not None and w * h > half else 1
    ow, oh, step = (w + every - 1) // every, (h + every - 1) // every, bpp * every
    out = bytearray(b"\xff") * (ow * oh * 4)
    for y in range(oh):
        start = y * every * stride + 1
        row, a, b = raw[start:start + w * bpp], y * ow * 4, (y + 1) * ow * 4
        out[a:b:4], out[a + 1:b:4], out[a + 2:b:4] = row[2::step], row[1::step], row[0::step]
    return ow, oh, out


_TABLES = {}


def faded(pixels, level):
    """Premultiplied BGRA `pixels` at `level` of 255: every byte, the alpha too, scaled by it."""
    if level >= 255:
        return pixels
    table = _TABLES.get(level)
    if table is None:
        table = _TABLES[level] = bytes((v * level + 127) // 255 for v in range(256))
    return pixels.translate(table)


class Crossfade:
    """The whole still, more transparent at every step. Every step is the still's bytes again, scaled: `step` gives
    (x, y, width, height, pixels) for Player.overlay, or None for nothing."""
    rate = STEPS
    moves = False

    def step(self, width, height, pixels, progress):
        level = int(round(255 * (1.0 - progress)))
        return (0, 0, width, height, faded(pixels, level)) if level > 0 else None

    def same(self, a, b):
        """True when two moments of the transition draw the same thing (a step is left out then)."""
        return int(round(255 * (1.0 - a))) == int(round(255 * (1.0 - b)))


class Move:
    """A wipe or a slide: the still is not changed, a smaller and smaller part of it is drawn. mctl-render's own draws
    the same geometry at the inside size (`move_pass` in render/src/main.c, MOVE_LIST; a test holds the two together).
    The still's bytes are
    written to a file once; `step` gives (x, y, offset, width, height) for Player.overlay_part: draw `width` x
    `height` pixels of the file, beginning `offset` bytes into it, at x, y. The rows keep the still's own length in
    the file (the stride), which is how a part that begins in the middle of a row is read. Nothing is rewritten
    and nothing is worked out in Python; the player copies the part that is still to be seen.

    `cut` says which side of the still goes first and `shift` whether what is left moves there (a slide) or stays
    where it was (a wipe): ("left", False) is the wipe from the left, ("left", True) the slide off to the left."""
    rate = MOVES
    moves = True

    def __init__(self, cut, shift):
        self.cut, self.shift = cut, shift

    def gone(self, width, height, progress):
        """Columns or rows of the still that are gone at `progress`."""
        return int(round(max(0.0, min(1.0, progress)) * (width if self.cut in ("left", "right") else height)))

    def step(self, width, height, pixels, progress):
        n = self.gone(width, height, progress)
        if self.cut in ("left", "right"):
            if n >= width:
                return None
            first = self.cut == "left"                   # the still's left columns go: what is left begins n columns in
            x = (0 if self.shift else n) if first else (n if self.shift else 0)
            return (x, 0, n * 4 if first else 0, width - n, height)
        if n >= height:
            return None
        first = self.cut == "top"
        y = (0 if self.shift else n) if first else (n if self.shift else 0)
        return (0, y, n * width * 4 if first else 0, width, height - n)

    def same(self, a, b):
        return int(round(a * 4096)) == int(round(b * 4096))     # finer than any screen's pixels: the worker's rate decides


BLENDS = {"crossfade": Crossfade,
          "wipe-from-left": lambda: Move("left", False), "wipe-from-right": lambda: Move("right", False),
          "wipe-from-top": lambda: Move("top", False), "wipe-from-bottom": lambda: Move("bottom", False),
          "slide-left": lambda: Move("left", True), "slide-right": lambda: Move("right", True),
          "slide-up": lambda: Move("top", True), "slide-down": lambda: Move("bottom", True)}


class Transitions:
    """Three locks and three counters, and no more (if a change seems to need a fourth of either, look again for
    a way to make these carry it):

    | lock       | guards                                                          | who waits for it                    |
    | ---------- | --------------------------------------------------------------- | ----------------------------------- |
    | `_holding` | one still is taken at a time, from the freeze to the overlay     | only another play's still. Never end() |
    | `_io`      | one overlay command at a time, each after a look at the token    | a step, a still being laid, end() for its one removal |
    | `_mark`    | the counters and the fields beside them                         | nobody for long: never held over a question to the player |

    Their places among all the locks of playing, stopping and the picture's level are in mctl/locks.py, which is the
    one written order (and which the tests check at every taking): `_holding`, then the player's own lock
    (`Player._lock`, under which `Api.play` claims the screen with its ticket and later looks and loads as one
    step, and under which every newer wish is made), then `_io`, then `_mark`. A still is never taken with the
    player's lock held, and a hold never waits for the player's lock.

    | counter  | goes up at                                                    | who looks at it                                   |
    | -------- | ------------------------------------------------------------- | ------------------------------------------------- |
    | `_token` | every hold that begins and every end()                         | a hold, its steps and its worker: is this transition still the current one |
    | `_gen`   | every play of a clip (`claim`) and every other newer wish (`newer`, `end(newer=True)`) | a play before its still, before the still is laid and with its load: is this still the newest wish |
    | `_ends`  | every end()                                                   | a play that waited for its turn: was its blend ended meanwhile (the clip loads without it) |

    Beside them: `_held`, the token of the newest hold that began, and `_paused`, true while a hold has frozen the
    clip and nobody has thawed it; the hold named by `_held` owns that thaw. And `_scaling`, (pid, True or False):
    whether that player process draws an overlay at a size of its own (D89), asked once per process, by a hold,
    under `_io`, before it freezes anything, and only while nothing of ours is on the screen."""

    def _effect_on(self):
        """The name of the effect that is on, from the effects' own memory (no question to the player, no lock), or
        None. Only for the words of a give-up."""
        try:
            seen = self.api.effects._seen()
            return seen["id"][:-3] if seen else None
        except Exception:
            return None

    def __init__(self, api, clock=time.monotonic, sleep=time.sleep, thread=True, log=None):
        self.api = api
        self._clock, self._sleep, self._thread = clock, sleep, thread
        self.log = log or (lambda line: None)
        self._holding = locks.make("transitions.holding")        # their places among all the locks: mctl/locks.py
        self._io = locks.make("transitions.io")
        self._mark = locks.make("transitions.mark")
        self._token = 0                     # goes up at every hold and every end: who holds an older one stops
        self._still = None                  # (width, height, pixels) while a transition holds or runs
        self._up = False                    # an overlay of ours may be on the player
        self._pid = None                    # the player the still was given to: a restarted one never had it
        self._held = 0                      # the token of the newest hold that began
        self._paused = False                # the clip is frozen by a hold, not by somebody: whoever holds `_held` owns the thaw
        self._gen = 0                       # the play generation: goes up at every play of any kind, Stop and quit (`claim`, `newer`)
        self._ends = 0                      # goes up at every end(): a play that waits its turn sees that its blend is off
        self.running = None                 # the name of the transition that holds or runs
        self.given_up = ""                  # why this box dips instead, until the transition is chosen again or RETRY has passed
        self._gave_up_at = None             # when, by the clock
        self._slow = []                     # the seconds of the slow stills in a row so far
        self._odd = 0                       # the stills of the wrong size in a row so far
        self._large = ""                    # the same for a screen that is too large, from the last look at it
        self.late = []                      # with no threads (tests): the removals `_once_more` would send later
        self.last = {}                      # what the last one did: {"name", "still_ms", "steps", "seconds", "dropped", "ended",
        #                                     "still": "window" or "video", "still_size": [w, h] as sent, "drawn": [x, y, w, h] on the screen}
        self._scaling = None                # (pid, bool): does that player draw an overlay at a size of its own (D89)
        self._misses = 0                    # stills of the clip in a row that were not what the player said (D89)
        self._no_clip = None                # the player process that gets stills of the window only, after MISSES of those

    # -- what the box will do --
    def fallback(self):
        """Why a transition would not be done now, or "": the reason the box gave up, or a screen too large at the
        last look (`look`). Nothing is asked of the player: every status request comes through here. A box that
        gave up RETRY seconds ago tries again from now on."""
        if self.given_up and self._gave_up_at is not None and self._clock() - self._gave_up_at >= RETRY:
            self.log("nxlx-web: transitions: trying again, %d minutes after giving up" % int(RETRY // 60))
            self.given_up, self._gave_up_at, self._slow, self._odd = "", None, [], 0
        return self.given_up or self._large

    def look(self):
        """Look at the screen's size (one question to the player), then `fallback`. For a play, not for a status."""
        try:
            size = self.api.player.osd_size()
        except Exception:
            size = None
        self._large = "the screen is larger than 2560 x 1440" if size and size[0] * size[1] > MAX_PIXELS else ""
        return self.fallback()

    def busy(self):
        """True while a still is being taken or a transition holds or runs: the screen is a play's from its tap on.
        Asks nothing and waits for nothing."""
        return self.running is not None or self._holding.locked()

    def chosen_again(self):
        """Somebody saved the transition (or pressed Try again, which saves it): the box tries again."""
        self.given_up, self._gave_up_at, self._slow, self._odd = "", None, [], 0
        self.look()

    def current(self, token):
        with self._mark:
            return bool(token) and token == self._token

    # -- which wish is the newest --
    def claim(self):
        """A play of a clip begins: it is the newest wish from now on. Returns its ticket, to be taken by the caller
        before any thread is started and before any lock is waited for, and handed to `hold`, `newest` and
        `ended_since`."""
        with self._mark:
            self._gen += 1
            return (self._gen, self._ends)

    def newer(self):
        """Something else became the newest wish (another way of playing, a Stop, a generator, the player's quit):
        a play that is still on its way (taking its still, or waiting its turn to) loads nothing after this."""
        with self._mark:
            self._gen += 1
            return self._gen

    def newest(self, ticket):
        with self._mark:
            return ticket[0] == self._gen

    def generation(self):
        """The count of wishes so far: it moves with every play, Stop and generator (claim, newer, end with newer).
        The render bridge (D94) reads it to tell a picture that ended by itself from one that something newer took."""
        with self._mark:
            return self._gen

    def ended_since(self, ticket):
        """True if an end() came since the ticket was taken: Blackout, a fade, an opacity change. The play's clip
        still loads, without its blend, and it leaves the picture's brightness to whoever set it since."""
        with self._mark:
            return ticket[1] != self._ends

    # -- one transition --
    def hold(self, name, ticket=None, wanted=None, seconds=None):
        """Lay a still of the screen over everything, in place of a transition that still runs. Returns a token
        (never 0) if it is there: then the new clip can be started under it, and `run(token, ...)` must follow.
        Returns 0, with no still on the screen, the clip thawed if this froze it and nothing left behind, if there
        is no such blend, the box dips instead (`fallback`), nothing is loaded in the player, an access code is on
        the display (its pixels would go into the still), an `end()` came meanwhile, or the still failed. A still
        that failed or took the player too long makes the box give up (`given_up`): the next plays dip.

        `ticket` is the play's own (`claim`). A play whose turn comes after a newer wish, or after an end(), returns
        0 at once and has touched nothing: it did not freeze the clip, take a still or stop the transition that
        runs. So of many plays that queue here only the newest takes a still. `wanted` is asked just before the
        still is laid down: False (the screen went dark meanwhile) and it is not. `seconds` is the duration the
        transition is asked to take: a still that took longer than that makes the box give up at once."""
        blend = BLENDS.get(name)
        player = self.api.player
        if blend is None or not hasattr(player, "still"):
            return 0
        with self._holding:
            with self._mark:
                if ticket is not None and (ticket[0] != self._gen or ticket[1] != self._ends):
                    return 0
                if self.fallback():             # looked at here, in turn: the still before this one may have given up
                    return 0
                self._token += 1
                token = self._held = self._token
                inherited = self._paused        # an older hold froze the clip and nobody has thawed it: it is this one's now
            began = self._clock()               # from here: the wait behind another play's still is not this still's time
            froze, laid = inherited, False
            path = os.path.join(player.rundir, "transition-%d.png" % os.getpid())
            # What plays now, by the player's own count of changes of hands (this play has claimed the screen
            # already). A still that fails after something else took the screen is not the box being slow: a still
            # of the clip is of the clip's size, and a generator or a list loaded meanwhile has another (D89).
            epoch = getattr(player, "source_epoch", None)
            kind, pid = "window", None
            try:
                if self.api.access_on_screen():
                    return self._let_go(token, froze)
                # A player that runs with nothing loaded (after Stop, at power-up: on a box the player always
                # runs) has no picture to take a still of. No word in the log: this is the ordinary first play.
                if player.ipc.request("get_property", "idle-active") is True:
                    return self._let_go(token, froze)
                size = player.osd_size()
                if not size and self._no_screen(player):
                    # None was connected when the player started: there is nothing to take a still of, which says nothing
                    # of how this node copes. A cut, never a give-up, so the first play after the screen has come blends.
                    self.log("nxlx-web: no %s, a cut instead: the player has no screen" % name)
                    return self._let_go(token, froze)
                if not size or size[0] * size[1] > MAX_PIXELS:
                    raise StillError("no screen size")
                pid = player.ipc.request("get_property", "pid")
                # What kind of still, and at what size (D89), decided before the freeze: where the player draws an
                # overlay at a size of its own, the clip's own picture when that is the screen and smaller than it,
                # else the window; a large one at half its size. `place` is where it is drawn on the screen; None
                # where the player cannot scale, which is the full-size way of D71, command for command.
                place, half, clip = None, None, None
                if self._scales(player, pid):
                    spot = self._clip_spot(player, size, pid)
                    # A wipe or a slide moves across the whole screen: over a clip with bars beside it a still of
                    # the clip alone would stop at the bar's edge, with the new clip already showing beyond it. So
                    # they take the window unless the clip's place is the whole screen (the review of #138, M1).
                    if spot is not None and blend().moves and spot[0] != (0, 0, size[0], size[1]):
                        spot = None
                    if spot is not None:
                        kind, (place, clip), half = "video", spot, HALF_ANY
                    else:
                        place, half = (0, 0, size[0], size[1]), HALF_WINDOW
                froze = inherited or player.ipc.request("get_property", "pause") is not True
                if froze and not inherited:
                    self._mark_frozen(player, pid)      # before the freeze: a panel that dies from here on is found out at its next start
                player.pause(True)              # the outgoing picture stands still from the tap on (see the top)
                if froze:
                    with self._mark:
                        self._paused = True
                # The player writes into this file, which is ours: it is made here, group-writable as the units'
                # umask leaves every file of the panel, and removed here whatever happens.
                os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o660))
                shot = self._clock()            # the still alone: the player's screenshot and its reading
                if kind == "video":
                    player.still(path, "video")
                else:
                    player.still(path)
                w, h, pixels = read_still(path, size, half, within=kind == "video")
                shot = self._clock() - shot
                if kind == "video":
                    # its size, as the player gave it before the freeze (halved as read_still halves), and its shape
                    want = clip if clip[0] * clip[1] <= HALF_ANY else ((clip[0] + 1) // 2, (clip[1] + 1) // 2)
                    if (w, h) != tuple(want):
                        raise StillError("the still of the clip is %d x %d, not the %d x %d the player said" % (w, h, want[0], want[1]))
                    if abs(w * place[3] - h * place[2]) > 0.02 * w * place[3]:
                        raise StillError("the still of the clip is %d x %d, not the shape of its place on the screen (%d x %d)" % (w, h, place[2], place[3]))
                if place == (0, 0, w, h):
                    place = None                # nothing to scale: the commands of D71
                # An end() does not wait for a still (Stop and Blackout act at once), so the still looks for one:
                # here, before it is laid down, and again under the overlay's lock, where end() takes it off.
                stale = ticket is not None and (not self.newest(ticket) or self.ended_since(ticket))
                if stale or not self.current(token) or self.api.access_on_screen() or (wanted is not None and not wanted()):
                    return self._let_go(token, froze)
                with self._io:
                    if not self.current(token):
                        return self._let_go(token, froze, locked=True)
                    laid = True
                    with self._mark:
                        self._up = True
                    self._lay(blend(), w, h, pixels, place)
                    with self._mark:
                        # An end() that came while the still was laid (it marks at once, and then waits for `_io`
                        # to take the overlay off): the still is not this hold's any more, and goes here.
                        if token != self._token:
                            raise StillError("ended while the still was laid")
                        self._still, self.running, self._pid = (w, h, pixels, place), name, pid
            except Exception as e:              # every kind: a frozen clip and a 500 are worse than any cause
                ended = not self.current(token)
                gone = isinstance(e, PlayerError) and ("not running" in str(e) or "ipc error" in str(e))
                self._let_go(token, froze, remove=laid)
                if not ended:
                    self.log("nxlx-web: no %s, a cut instead: %s" % (name, e))
                    moved = epoch is not None and getattr(player, "source_epoch", None) != epoch
                    if kind == "video" and not gone and "no reply" not in str(e):
                        # a still of the clip that failed or is not what was expected (the player refused that kind
                        # of screenshot, or the clip changed hands): a cut, never a give-up; the window's next
                        self._clip_missed(pid)
                    elif not gone and not moved and isinstance(e, WrongSize):
                        # counted as slow stills are: one is a cut, and only a run of them says something of this player
                        self._odd += 1
                        if self._odd >= SLOW_IN_A_ROW:
                            self._give_up("%d stills in a row were not of the screen's size" % self._odd)
                    elif not gone and not moved:    # a player that went away, or a picture that changed hands, is not a box that is too slow
                        self._give_up("the still failed (%s)" % (str(e) or type(e).__name__)[:80])
                if "no reply" in str(e):
                    self._once_more()
                return 0
            finally:
                try:
                    os.unlink(path)
                except OSError:
                    pass
            took = self._clock() - began
            self._odd = 0
            if kind == "video":
                with self._mark:
                    self._misses = 0
            self.last = {"name": name, "still_ms": int(round(shot * 1000)), "hold_ms": int(round(took * 1000)), "steps": 0,
                         "seconds": 0.0, "ended": "", "still": kind, "still_size": [w, h], "drawn": list(place or (0, 0, w, h))}
            # One slow still is used and nothing more: the blend starts late this once. The box gives up when
            # stills are slow one after the other, or when one took hopelessly long. The duration asked for is not
            # part of the rule: at the box's own default of one second it made every slow still the last one.
            if shot > SLOW:
                self._slow.append(shot)
                self.log("nxlx-web: transitions: the still took %.2f seconds (of %.2f from the tap)" % (shot, took))
                if shot > HOPELESS:
                    self._give_up("the still took %.1f seconds" % shot)
                elif len(self._slow) >= SLOW_IN_A_ROW:
                    self._give_up("%d stills in a row took over a second (%s)" % (len(self._slow), ", ".join("%.1f" % s for s in self._slow)))
            else:
                self._slow = []
            return token

    @staticmethod
    def _no_screen(player):
        """True only when the player answers that its screen is 0 wide, which is what mpv says without a video output.
        `osd_size` gives None for that and for a player that did not answer; the second is no missing screen."""
        try:
            width = player.ipc.request("get_property", "osd-width")
        except PlayerError:
            return False
        return isinstance(width, (int, float)) and not isinstance(width, bool) and width <= 0

    def _scales(self, player, pid):
        """True if the player process `pid` draws an overlay at a size of its own (D89). Asked once per process,
        with one transparent pixel under our overlay's number (`Player.overlay_scales`), so only while nothing of
        ours is on the screen: with a still up (a play during a transition) the answer is "no" this once, which is
        the full-size way. A player that does not answer is asked again next time. One line in the log for a
        player that cannot."""
        probe = getattr(player, "overlay_scales", None)
        if probe is None:
            return False
        with self._mark:
            known = self._scaling
        if known is not None and known[0] == pid:
            return known[1]
        with self._io:
            with self._mark:
                if self._up:
                    return False
            try:
                took = bool(probe(OVERLAY_ID))
            except (PlayerError, OSError):      # no answer, or the pixel's file could not be written: cannot tell
                return False
        with self._mark:
            self._scaling = (pid, took)
        if not took:
            self.log("nxlx-web: transitions: this player (process %s) cannot draw an overlay at another size (mpv before 0.38): "
                     "stills are taken of the window and sent at full size" % pid)
        return took

    def _drawn_over(self):
        """True when something of the panel's own may be drawn over the clip besides the still: the picture over
        the video (mctl/overlay.py, overlay 10: the masks combined, D100). A still of the clip alone would leave them out.
        (The access codes and the player's on-screen text make a transition dip before this is asked: `hold`.) When
        unsure, yes."""
        from . import overlay as overlay_mod
        try:
            return overlay_mod.showing(self.api.settings.data["overlay"])
        except Exception:
            return True

    def _clip_spot(self, player, size, pid):
        """Where to lay a still of the clip at its own size: ((x, y, width, height) on the screen, (width, height) of
        the clip's picture), or None for a
        still of the window (`Player.video_place` says when the clip's own picture is the screen). None for the
        rest of a player process in which two stills of the clip in a row were not what was expected."""
        place = getattr(player, "video_place", None)
        with self._mark:
            off = self._no_clip == pid
        if place is None or off or self._drawn_over():
            return None
        try:
            spot = place(tuple(size))
        except PlayerError:
            return None
        return (tuple(spot[0]), tuple(spot[1])) if spot else None

    def _clip_missed(self, pid):
        """A still of the clip was not of the size or the shape its place on the screen said (D89). Once is a cut
        and no reason to give up: the clip may have changed hands between the look and the screenshot (a
        generator's carrier is loaded before the player counts the change). MISSES in a row, and this player
        process gets stills of the window from then on, which is the way that works everywhere."""
        with self._mark:
            self._misses += 1
            stop = self._misses >= MISSES and self._no_clip != pid
            if stop:
                self._no_clip, self._misses = pid, 0
        if stop:
            self.log("nxlx-web: transitions: %d stills of the clip in a row were not what the player said; stills of the window "
                     "from now on for this player (process %s)" % (MISSES, pid))

    def _source(self):
        return os.path.join(self.api.player.rundir, "transition-%d.bgra" % os.getpid())

    def _lay(self, blend, w, h, pixels, place=None):
        """The whole still on the screen at `place` (see `_show`), as the blend's first moment (under `_io`). For a
        wipe or a slide the still's bytes go into a file first, once: every step then names a part of it. One more row of nothing
        follows the picture, because the player maps `offset` plus `height` whole rows, and a part that begins in
        the middle of a row would otherwise end past the file. The file comes by a rename: the player may still be
        reading the one before it (a second play during a transition)."""
        if blend.moves:
            path = self._source()
            fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o640)
            with os.fdopen(fd, "wb") as f:
                os.fchmod(f.fileno(), 0o640)
                f.write(pixels)
                f.write(bytes(w * 4))
            os.replace(path + ".tmp", path)
        self._show(blend, w, h, pixels, 0.0, place=place)

    @staticmethod
    def on_screen(place, w, h, x, y, pw, ph):
        """The part (x, y, pw, ph) of a still of w x h, where the still is drawn at `place` (x, y, width, height on
        the screen): (x, y, width, height) of that part on the screen. Both edges are rounded, so parts side by
        side meet, and a part is never drawn less than a pixel wide."""
        X, Y, W, H = place
        left, top = X + int(round(x * W / float(w))), Y + int(round(y * H / float(h)))
        right, bottom = X + int(round((x + pw) * W / float(w))), Y + int(round((y + ph) * H / float(h)))
        return left, top, max(1, right - left), max(1, bottom - top)

    def _show(self, blend, w, h, pixels, progress, part=None, place=None):
        """Draw the blend at `progress` (under `_io`). False if it has nothing more to draw. `part` is what
        `blend.step` gave for this moment, where the caller has asked already: a crossfade's step scales the whole
        still, and that is done once. `place`: where the still is drawn on the screen, at a size of the player's
        (D89); None for the still's own size at 0, 0, which is D71's commands as they were."""
        part = blend.step(w, h, pixels, progress) if part is None else part
        if part is None:
            return False
        player = self.api.player
        if blend.moves:
            x, y, offset, pw, ph = part
            if place is None:
                player.overlay_part(OVERLAY_ID, self._source(), x, y, offset, pw, ph, w * 4)
            else:
                sx, sy, sw, sh = self.on_screen(place, w, h, x, y, pw, ph)
                player.overlay_part(OVERLAY_ID, self._source(), sx, sy, offset, pw, ph, w * 4, sw, sh)
        elif place is None:
            player.overlay(OVERLAY_ID, *part)
        else:
            x, y, pw, ph, shown = part
            sx, sy, sw, sh = self.on_screen(place, w, h, x, y, pw, ph)
            player.overlay(OVERLAY_ID, sx, sy, pw, ph, shown, sw, sh)
        return True

    def _let_go(self, token, froze, remove=False, locked=False):
        """A hold that began and does not come about. If it is still the current one, the still that was on the
        screen before it goes too (this hold took its place); if an end() or a newer hold came, the screen is
        theirs and only what this hold itself laid (`remove`) is taken off. The clip plays on if this hold froze
        it. Returns 0. `locked`: the caller holds `_io`."""
        with self._mark:
            mine = token == self._token
            if mine:
                self._still, self.running = None, None
            up = self._up and (mine or remove)
        if up:
            if locked:
                self._remove()
            else:
                with self._io:
                    if not self._newer_up(token):
                        self._remove()
        if froze:
            self._thaw()
        return 0

    def _frozen_path(self):
        return os.path.join(self.api.player.rundir, FROZEN_FILE)

    def _mark_frozen(self, player, pid):
        """D112: leave a small record in the runtime folder that this hold is about to freeze the clip: the player's
        process and what it plays. Written by a rename, so a record is whole or absent. It goes when the hold's freeze
        ends (`_unmark_frozen`); `tidy` reads one that a panel that died left. Never raises: a record that cannot be
        written leaves the freeze as it was before the record existed."""
        try:
            try:
                path = player.ipc.request("get_property", "path")
            except Exception:
                path = None
            body = json.dumps({"player": pid, "path": path if isinstance(path, str) else None}).encode()
            name = self._frozen_path()
            fd = os.open(name + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o660)
            with os.fdopen(fd, "wb") as f:
                f.write(body)
            os.replace(name + ".tmp", name)
        except Exception:
            pass

    def _unmark_frozen(self):
        for name in (self._frozen_path(), self._frozen_path() + ".tmp"):
            try:
                os.unlink(name)
            except OSError:
                pass

    def _thaw(self):
        with self._mark:
            self._paused = False
        # The record goes only once the player has answered: until then the clip may still be frozen, and the next panel must know.
        try:
            self.api.player.pause(False)
        except Exception:
            return
        self._unmark_frozen()

    def _newer_up(self, token):
        with self._mark:
            return self._still is not None and self._token != token

    def _remove(self):
        """Take the overlay off the player and forget it (under `_io`). Its file goes with it."""
        with self._mark:
            self._up = False
        try:
            self.api.player.overlay_remove(OVERLAY_ID)
        except Exception:
            pass
        for name in (self._source(), self._source() + ".tmp"):
            try:
                os.unlink(name)
            except OSError:
                pass

    def run(self, token, seconds):
        """The new clip has been started under the still that `hold` returned `token` for: wait for its first
        frame, then take the still away over `seconds`. Returns at once; the work is a thread's. Nothing happens
        if that hold is no longer the current one (another play or an end() came since): two plays close together
        must never both step."""
        with self._mark:
            if token and token == self._held:
                self._paused = False            # the new clip plays (a load unfreezes): nothing to thaw any more
                self._unmark_frozen()
            if not token or token != self._token or self._still is None:
                return
            name = self.running
        if self._thread:
            threading.Thread(target=self._work, args=(token, seconds, name), name="transition", daemon=True).start()
        else:
            self._work(token, seconds, name)

    def end(self, why="ended", newer=False):
        """Take the still off now. Called by everything the still would be wrong over: Blackout, a fade, a change of
        opacity, Stop, another way of playing. It never waits for a still that is being taken: it marks that hold
        as ended, which the hold sees before it lays anything down, and a play that waits its turn sees it when
        its turn comes. It waits for at most one step that is on its way to the player, and then sends one command.
        With `newer` (Stop, another way of playing, a generator, the player's quit) a play on its way also loads
        nothing after this (see `newer`). No command is sent when no still is up."""
        with self._mark:
            self._token += 1
            self._ends += 1
            if newer:
                self._gen += 1
            had = self._still is not None
            self._still, self.running = None, None
            if had:
                self.last["ended"] = why
            up = self._up
            gen = self._gen
        if up:
            with self._io:
                if not self._newer_up(0):
                    self._remove()
        return gen

    def abandon(self, token):
        """The clip of the play that holds `token` did not start after all (it failed, or a newer wish came): its
        still goes, if it is still the one on the screen, and the old clip plays on, if that hold froze it. A still
        that a newer play has laid since is not this play's to take off."""
        with self._mark:
            thaw = self._paused and bool(token) and token == self._held     # a newer hold has taken the freeze over
            mine = bool(token) and token == self._token and self._still is not None
            if mine:                            # not an end(): no token and no count moves, so a play that waits its
                self._still, self.running = None, None      # turn keeps its blend
                self.last["ended"] = "the new clip did not start"
            up = mine and self._up
        if up:
            with self._io:
                if not self._newer_up(token):
                    self._remove()
        if thaw:
            self._thaw()

    def _once_more(self):
        """A command the player did not answer in time may still be run by it later, after this side gave up and
        took the still off: the still would then be back with nobody to remove it. So the removal is sent once
        more, LATE seconds on, unless a newer still is up by then. (Not seen; it cannot be ruled out from here.)"""
        def again():
            with self._io:
                if not self._newer_up(0):
                    self._remove()
        if self._thread:
            timer = threading.Timer(LATE, again)
            timer.daemon = True
            timer.start()
        else:
            self.late.append(again)

    def _give_up(self, why):
        self.given_up = why + "; dipping to black instead. The node tries again in %d minutes, or at once when the transition is chosen again" % int(RETRY // 60)
        self._gave_up_at, self._slow, self._odd = self._clock(), [], 0
        self.log("nxlx-web: transitions given up: %s" % why)

    def _first_frame(self):
        """True when the new clip's first frame is drawn, or nothing plays any more. Raises PlayerError."""
        ipc = self.api.player.ipc
        try:
            if isinstance(ipc.request("get_property", "time-pos"), (int, float)):
                return not ipc.request("get_property", "seeking")
        except PlayerError as e:
            if "unavailable" not in str(e):
                raise
        return ipc.request("get_property", "idle-active") is True

    def _dropped(self):
        """Frames the player has dropped so far (its output and its decoder), or None if it cannot say."""
        total = 0
        for prop in ("frame-drop-count", "decoder-frame-drop-count"):
            try:
                v = self.api.player.ipc.request("get_property", prop)
            except PlayerError:
                return None
            total += v if isinstance(v, int) and not isinstance(v, bool) else 0
        return total

    def _draw(self, token, progress):
        """One step of the transition `token` at `progress`, if it is still the current one. "drawn", "over" (the
        blend has nothing more to draw) or "ended". Raises PlayerError; Gone for a player that is another one."""
        with self._io:
            with self._mark:
                if token != self._token or self._still is None:
                    return "ended"
                (w, h, pixels, place), name, pid = self._still, self.running, self._pid
            blend = BLENDS[name]()
            part = blend.step(w, h, pixels, progress)       # once: for a crossfade this is the whole still, scaled
            if part is None:
                return "over"
            try:
                same = self.api.player.ipc.request("get_property", "pid") == pid
            except PlayerError as e:
                raise Gone(str(e))
            if not same:
                raise Gone("the player was restarted")
            self._show(blend, w, h, pixels, progress, part, place)
            return "drawn"

    def _work(self, token, seconds, name):
        deadline = self._clock() + FIRST_FRAME
        mine = False
        try:
            while self._clock() < deadline:
                if not self.current(token):
                    return
                try:
                    if self._first_frame():
                        break
                except PlayerError as e:
                    raise Gone(str(e))
                self._sleep(POLL)
            dropped = self._dropped()
            blend = BLENDS[name]()
            began, steps, before = self._clock(), 0, 0.0
            while True:
                progress = (self._clock() - began) / seconds if seconds > 0 else 1.0
                if progress >= 1.0:
                    break
                if not steps or not blend.same(before, progress):
                    did = self._draw(token, progress)
                    if did == "ended":
                        return
                    if did == "over":
                        break
                    steps, before = steps + 1, progress
                elif not self.current(token):
                    return
                # until the next step's moment by the clock (not a step's length after this one: a step costs time)
                wait = began + (int((self._clock() - began) * blend.rate + 1e-6) + 1) / blend.rate - self._clock()
                self._sleep(max(wait, 0.002))       # always some: whoever ends this must get the overlay's lock
            after = self._dropped()
            lost = after - dropped if dropped is not None and after is not None else 0
            with self._io:
                with self._mark:
                    if token != self._token:
                        return
                    self.last.update(steps=steps, seconds=round(self._clock() - began, 3), dropped=lost, ended="done")
                    self._still, self.running = None, None
                self._remove()
            if seconds >= 0.5 and steps < MIN_RATE * seconds:
                self._give_up("%d steps in %.1f seconds" % (steps, seconds))
            elif lost > MAX_DROPS * max(seconds, 1.0):
                # The frames are counted whatever dropped them: a blend that stutters falls back. But with an effect
                # on (it stays on over the incoming clip, also out of a shader, D74) "the clip dropped" would blame
                # the clip for what the effect may cost, and name nothing the operator can do: the reason says so.
                fx = self._effect_on()
                if fx:
                    self._give_up("frames were dropping during the change with the effect %s on (%d in %.1f seconds); taking the effect off may help" % (fx, lost, seconds))
                else:
                    self._give_up("the clip dropped %d frames in %.1f seconds" % (lost, seconds))
        except Exception as e:
            # A player that went away or was restarted has lost the still with everything else: nothing to learn.
            # Any other failure of a step (no reply in time, a file that cannot be written) and the box gives up.
            with self._io:
                with self._mark:
                    mine = token == self._token
                    if mine:
                        self.last["ended"] = "the player: %s" % e
                        self._still, self.running = None, None
                if mine:
                    self._remove()
            if mine and not isinstance(e, Gone) and "not running" not in str(e):
                self._give_up("a step failed (%s)" % (str(e) or type(e).__name__)[:80])
            if "no reply" in str(e):
                self._once_more()

    def tidy(self):
        """When the panel starts: a still an earlier panel process left on the player comes off (nobody would take
        it away), and what that process left in the runtime folder goes (D70). On a box one panel owns that folder;
        two panels started by hand in one folder on a desk would take each other's still away."""
        player = self.api.player
        try:
            player.overlay_remove(OVERLAY_ID)
        except Exception:
            pass
        rundir = getattr(player, "rundir", None)
        if rundir:
            self._thaw_left_frozen(player, rundir)
            paths.remove_leftovers(rundir, STILL_NAME)
            paths.remove_leftovers(rundir, FROZEN_NAME)
            paths.remove_leftovers(rundir, re.escape("overlay-%d.bgra" % OVERLAY_ID))

    def _thaw_left_frozen(self, player, rundir):
        """D112: a record of a freeze that an earlier panel process made and did not end. The clip is thawed only if
        it is still the one that process froze: the same player process, still paused, and still the same file. A
        player that was restarted, or a clip loaded since (a load unfreezes), or a clip that is not paused leaves
        nothing to do, and a pause that an operator made later is not ours. The record goes either way. Never raises."""
        name = os.path.join(rundir, FROZEN_FILE)
        try:
            fd = os.open(name, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(fd, "rb") as f:
                record = json.loads(f.read(4096).decode())
        except (OSError, ValueError):
            return
        finally:
            self._unmark_frozen_in(rundir)
        try:
            if not isinstance(record, dict) or not isinstance(record.get("player"), int):
                return
            ipc = player.ipc
            if ipc.request("get_property", "pid") != record["player"] or ipc.request("get_property", "pause") is not True:
                return
            if record.get("path") is not None and ipc.request("get_property", "path") != record["path"]:
                return
            player.pause(False)
            self.log("nxlx-web: transitions: the clip an earlier panel froze for a transition plays again")
        except Exception:
            pass

    @staticmethod
    def _unmark_frozen_in(rundir):
        for n in (FROZEN_FILE, FROZEN_FILE + ".tmp"):
            try:
                os.unlink(os.path.join(rundir, n))
            except OSError:
                pass
