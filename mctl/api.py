# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The control API: pure request handling, no sockets.

`Api.handle(method, path, body, device, client)` returns (status, payload). The
HTTP layer (server.py) authenticates, enforces POST plus the CSRF header, and
calls this. Every input is validated here; nothing user-supplied reaches a shell
or a path unchecked.
"""

import copy
import hashlib
import ipaddress
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import tempfile
import threading
import time
import unicodedata
from urllib.parse import urlsplit

from . import dmx as dmx_mod, hardware, midi as midi_mod, netcfg, osc as osc_mod, presence as presence_mod, presets, profile as tiers_mod, streams as streams_mod, themes as themes_mod
from . import auth as auth_mod
from . import asktojoin as asktojoin_mod
from . import locks, mediadrive, paths, rootfs
from . import policy
from . import tz as tz_mod
from . import screenmode
from . import transitions as transitions_mod
from .auth import Auth, AuthError
from .modules import ModuleError
from .player import AUDIO_EXTENSIONS, ENDINGS, IMAGE_EXTENSIONS, PlayerError, VIDEO_EXTENSIONS
from .themes import ThemeError

MEDIA_EXTENSIONS = VIDEO_EXTENSIONS + IMAGE_EXTENSIONS + AUDIO_EXTENSIONS
PLAYLIST_EXTENSIONS = VIDEO_EXTENSIONS + IMAGE_EXTENSIONS      # what "play all" picks up: the old panel played pictures, not songs
SLIDE_MIN, SLIDE_MAX = 0.1, 3600
_NAME = re.compile(r"[^\x00-\x1f/\\]{1,120}")
_USB_LABEL = re.compile(r"[A-Za-z0-9._-]{1,64}")
USB_SCAN_LIMIT = 2000          # directory entries looked at per drive; a hostile drive can hold millions
USB_CACHE_SECONDS = 2.0
PRESET_MAX_FILES = 200         # files a preset will queue in the player
# The box's own callers of the API, by the id of the device they act as (midi.MIDI_DEVICE, osc.OSC_DEVICE,
# dmx.DMX_DEVICE, room.ROOM_DEVICE). Each runs its calls one after the other on the thread that reads the controller,
# so a call of theirs must not wait for the player longer than a question takes. A paired device's id is eight hex
# digits, so none of these can be one.
CONTROLLERS = ("midi", "osc", "dmx", "room")


def _usb_label_ok(label):
    """A drive folder name: the safe characters, and never '.', '..' or a hidden name."""
    return bool(_USB_LABEL.fullmatch(label)) and not label.startswith(".")
_MODULE_ID = re.compile(r"^[a-z][a-z0-9-]{1,40}$")


def valid_name(name):
    """A plain file name: no path parts, no control, bidi or other invisible characters, short enough for
    the filesystem in bytes (ext4 limit 255), not a dotfile."""
    if not isinstance(name, str) or not _NAME.fullmatch(name) or name in (".", "..") or name.startswith("."):
        return False
    if len(name.encode("utf-8", "surrogatepass")) > 200:
        return False
    # U+FFFD is what invalid UTF-8 from a client turns into: a name that is not really a name
    return "\ufffd" not in name and not any(unicodedata.category(ch) in ("Cc", "Cf", "Cs", "Co", "Cn") for ch in name)


def split_ref(name):
    """How a file of the media library is named. A plain name ("a.mp4") is a file in the node's media folder. On a media
    drive (D152) a file is "folder/name" with the folder one of mediadrive.FOLDERS ("loops/a.mp4"). Returns (folder or
    None, name), or None when it is neither."""
    if not isinstance(name, str):
        return None
    if "/" in name:
        folder, _, base = name.partition("/")
        return (folder, base) if folder in mediadrive.FOLDERS and valid_name(base) else None
    return (None, name) if valid_name(name) else None


def valid_ref(name):
    return split_ref(name) is not None


class ApiError(Exception):
    def __init__(self, status, message, retry_after=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.retry_after = retry_after


# why the effect came off (GET /api/effects "last") after a Stop that clears the screen (D165)
STOP_CLEARS = "a Stop that clears the screen took it off (a schedule entry, a room scene or a factory reset)"


def bad(message):
    return ApiError(400, message)


def graphics_showing(settings):
    """How many graphics are on the screen by the settings (the stage on and a graphic on)."""
    from . import graphics as graphics_mod
    try:
        with settings.lock:
            return graphics_mod.showing(settings.data.get("graphics"))
    except Exception:
        return 0


def number(body, key, lo, hi, integer=False):
    v = body.get(key)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not lo <= v <= hi:
        raise bad("%s must be a number from %s to %s" % (key, lo, hi))
    return int(v) if integer else float(v)


# Seen on the Pi 4 on 2026-10-08: with a still NDI source the picture IS on the screen (a camera pointed at the
# monitor showed it) and mpv still answers a snapshot with "error running command". Why is not known. So the words
# say what is known: the snapshot failed, the screen is not in doubt.
NDI_NO_SNAPSHOT = ("no snapshot of this NDI source could be made (the player could not copy its picture, which happens "
                   "with a still source); the picture on the screen is not affected")
OVERTAKEN = object()          # what Api._as_newest returns when its `ready` check said the wish was overtaken
VOLUME_MAX = 130              # percent: the top of the player's volume (100 is the file's own level); the status says it
PREVIEW_MIN_INTERVAL = 3.0    # seconds: a snapshot stalls playback for about a quarter second on a Pi 4, so viewers share one frame
PREVIEW_MAX_BYTES = 8 * 1024 * 1024
MAX_UPLOAD_BYTES = int(os.environ.get("NXLX_MAX_UPLOAD_MB", "8192")) * 1024 * 1024
FREE_SPACE_RESERVE = 200 * 1024 * 1024  # never fill the disk completely: the system needs room to work
CHUNK = 256 * 1024
MIN_UPLOAD_RATE = 20 * 1024   # bytes/second: slower than this after the grace period is abandoned
RATE_GRACE_SECONDS = 30.0


class Fader:
    """Ramps opacity in steps inside the player, on a background thread, so one
    request replaces the old one-process-per-step approach. The steps are paced
    against the clock, so a fade takes the seconds asked for whatever a step
    costs the player (sleeping a full step after each one made 2 seconds 2.6
    on a Pi 4). A write that costs more than its step makes fewer steps, never a
    longer fade: the steps whose time has passed are left out, and only the write
    that is in the player when the time is up, and the end after it, come late."""

    def __init__(self, apply, clock=time.monotonic, sleep=time.sleep):
        self._apply = apply
        self._clock, self._sleep = clock, sleep
        self._token = 0
        # `_lock` guards the token and the label, and nothing else is ever done while it is held: no callback, no
        # call to the player, no other lock. (A callback that ran under it once made every Blackout, opacity change
        # and Stop wait for a clip's load, and could deadlock against the start of a live input.)
        self._lock = locks.make("fader.lock")
        # `stepping` is held over one write of the picture's level: a step of a ramp, or a level somebody sets by
        # hand (Api takes it for Blackout, the Opacity slider, a Reset and a play's own level). A step looks at the
        # token inside it, so a step that was on its way cannot land after a level that was set since; whoever sets
        # a level waits for at most the one step that is in the player. Taken before `_lock`, never inside it.
        self.stepping = locks.make("fader.stepping")
        self.at = None          # the level the running or the last ramp wrote last (percent), under `stepping`; read with the label
        self._was = None        # (label, at) as `take` found them, until a ramp or another wish replaces them
        self.label = None       # "out" from a fade out until something else sets the picture, "in" while a fade in runs (read by the controller lights)

    def cancel(self):
        """Take the fader: a ramp that runs stops within a step. Returns the token of this taking (see `current`)."""
        with self._lock:
            self._token += 1
            self.label = None
            self._was = None
            return self._token

    def take(self):
        """Take the fader for the one fade button: a ramp that runs stops within a step, as after `cancel`, but
        what the fader was doing is KEPT (its label and the level it had reached) until a ramp or another wish for
        a level replaces it. The button decides from that inside the lock a level is written under (`was`). So of
        two presses that meet while the screen is black, the second does not find a fader that looks idle and
        take the picture for lit: it finds what the first found."""
        with self._lock:
            if self.label is not None:
                self._was = (self.label, self.at)
            self._token += 1
            self.label = None
            return self._token

    def was(self):
        """(label, level) of the ramp that runs, else what `take` kept, else (None, None). The level is the one
        the ramp wrote last, in percent."""
        with self._lock:
            if self.label is not None:
                return self.label, self.at
            return self._was or (None, None)

    def mark(self):
        """The token as it is now, to ask `current` with later: has anybody taken the fader since? Every wish for a
        level takes it (Blackout, the Opacity slider, a Reset, a Fade in, a Fade out, a ramp), so this is how
        something that loads for a while learns that a newer wish for the level came meanwhile."""
        with self._lock:
            return self._token

    def current(self, token):
        """True while nobody has taken the fader since `token` (from `ramp`, `cancel` or `mark`)."""
        with self._lock:
            return token is not None and token == self._token

    def hold(self, token, label, at):
        """While nobody has taken the fader since `token`: say it is doing `label` at `at` percent, with no ramp of
        its own. A live source's wait for its first frame is a fade in at 0 this way (D173 addendum), so the one fade
        button judges it as it judges a rise."""
        with self._lock:
            if token is not None and token == self._token:
                self.label, self.at = label, at

    def ramp(self, start, end, seconds, then=None, label=None, cancelled=None, missed=None):
        """`then` is called when the ramp has run to its end, `cancelled` when something else took the fader first
        (within a step). A play that dips hangs its clip on both: the clip must load either way (D71). `missed` is
        called with the ramp's token when the ramp ran to its end but its last write did not land (the apply said
        False). All are called with no lock held. Returns the ramp's token (see `current`)."""
        with self._lock:
            self._token += 1
            token = self._token
            self.label = label
            self.at, self._was = start, None
        steps = max(1, int(seconds * 20))
        began = self._clock()

        def run():
            wrote = None
            try:
                i = 0
                while i < steps:
                    # the next step, or the one the clock is in when the writes took longer than their steps; the last
                    # step is the end itself and is never left out
                    due = int((self._clock() - began) * steps / seconds) + 1 if seconds > 0 else steps
                    i = min(steps, max(i + 1, due))
                    with self.stepping:
                        with self._lock:
                            live = token == self._token
                        if live:
                            wrote = self._apply(start + (end - start) * i / steps)
                            with self._lock:
                                if token == self._token:
                                    self.at = start + (end - start) * i / steps
                    if not live:
                        return cancelled() if cancelled else None
                    wait = began + seconds * i / steps - self._clock()      # what is left of this step, if anything
                    if wait > 0:
                        self._sleep(wait)
            except BaseException:
                # The thread dies (an error other than the player's own, which the apply turns into False). While
                # nobody has taken the fader since, the ramp's end is written as one step and a label "in" it still
                # holds is cleared: a label left "in" for good would keep Auto from dipping or writing, and the
                # level short of where the ramp was going. A write that does not land goes to `missed`.
                with self.stepping:
                    with self._lock:
                        live = token == self._token
                    if live:
                        try:
                            wrote = self._apply(end)
                        except Exception:
                            wrote = False
                        with self._lock:
                            if token == self._token:
                                self.at = end
                                if self.label == "in":
                                    self.label = None
                if live and missed and wrote is False:
                    missed(token)
                raise
            with self._lock:
                over = token != self._token
                if not over and self.label == "in":
                    self.label = None
            if over:
                return cancelled() if cancelled else None
            if missed and wrote is False:
                missed(token)
            if then:
                then()
        threading.Thread(target=run, daemon=True).start()
        return token


class Api:
    def __init__(self, player, settings, auth, registry, themes, media_dir, board, addons_dir=None,
                 spawn=False, on_pin=None, osc=None, free_space=None, net=None, ip_json=None, net_sysfs="/sys/class/net",
                 usb_root=None, usb_link=None):
        self.player = player
        self.settings = settings
        self.auth = auth
        self.registry = registry
        self.themes = themes
        self.theme_store = themes_mod.Store(addons_dir)     # the owner's own themes (System > Look, "Add a theme")
        if addons_dir:
            self.theme_store.load(self.themes)              # so the store knows the file of each; what is there already stays
        self.drive_chooser = None   # the node's media drive (D143): set by server.build; None means the folder given here
        self.media_dir = media_dir
        self.usb_root = usb_root or os.environ.get("NXLX_USB_BASE", "/media/nxlx")     # one folder per mounted drive
        self.usb_link = usb_link or os.environ.get("NXLX_USB_DIR", "/media/usb")      # the newest drive, for the old presets
        self.board = board
        self.addons_dir = addons_dir
        self.spawn = spawn        # True only for development: start mpv ourselves
        self.on_pin = on_pin      # called with the new PIN so the box can show it
        self.osc = osc            # OscManager or None
        self._osc_key_shows, self.osc_clock = {}, None     # device id -> when the OSC key was shown to it (D78)
        self._free_space = free_space or self._statvfs_free
        self.net = net            # NetdClient or None
        self._sysfs = net_sysfs
        self._ip_json = ip_json or self._run_ip
        self.guests = policy.GuestControls(self)     # the lock on guest controls, their limits and confirms (D80)
        self._upload_lock = threading.Lock()  # one upload at a time: protects the SD card and the threads
        self._media_lock = threading.Lock()   # rename, delete and publishing an upload never interleave
        self.mix = {"opacity": 100, "blackout": False, "size": 100, "position": 0, "position_y": 0, "rotate": 0,
                    "flip_h": False, "flip_v": False}
        # True while a live source (NDI, the capture input, a stream) is what plays: the player is then held at speed 1
        # whatever the Mix speed is, and the Mix speed (levels["speed"]) comes back with the next clip.
        self._speed_held = False
        self._speed_held_at = 0.0
        self._speed_lock = locks.make("speed.hold", reentrant=True)      # looking at the hold and setting the player's speed are one step; its place: mctl/locks.py
        self.levels = {"volume": 100.0, "speed": 1.0}    # what was last set here (mpv's own start values until then); a
        self.fader = Fader(self._apply_opacity)          # MIDI fader reads them for pickup without asking the player
        self.transitions = transitions_mod.Transitions(self, log=lambda line: self.log(line))   # the crossfade (D71)
        self._preview_lock = threading.Lock()
        self._control_lock = threading.RLock()
        self._usb_cache = (0.0, [])
        self._preview = None      # (time, jpeg bytes) of the last frame
        self.scheduler = None     # Scheduler or None
        self.autostart = None     # Autostart or None
        self.pinscreen = None     # PinScreen or None
        self.recovery = None      # recovery.Recovery or None: the stick way in (D81)
        from . import controllercode as controllercode_mod
        self.controller_codes = controllercode_mod.ControllerCodes(self, log=lambda line: self.log(line))   # a code on the display from a MIDI controller (D61)
        # Ask to join (D176): requests from devices with no code, answered by an Owner; memory only. An Owner is let in only
        # for a request made where the PIN would be taken (D79)
        self.asks = asktojoin_mod.AskToJoin(auth, settings, owner_ok=self._ask_owner_ok, log=lambda line: self.log(line))
        self.sysd = None         # SysdClient or None (reboot, power off, set the clock)
        self.presence = presence_mod.Presence(controllers=policy.CONTROLLERS)    # who is connected now and what each changed (D126), memory only
        auth.on_revoke = lambda ident: self.presence.forget(ident)           # a removed device is gone from it at once
        self.events = None        # EventLog or None (mctl/events.py, D125): what happened on this node
        self.feedback = None      # FeedbackStore or None (mctl/feedback.py, D147): the faces and words sent from the Room screen
        self.fleet = None         # fleet.Fleet or None (mctl/fleet.py, D127): the other nodes on the network, and this one's announcement
        self.https = None         # httpsbox.HttpsBox or None: the secure connection (D79), set in server.build
        self.handover = None      # handover.Handover or None (mctl/handover.py, D132): the fleet list, acceptances, the deny file
        self.peers = None         # peer.Peers or None (mctl/peer.py, D132): checked calls to the nodes this one approves
        self.tickets = None       # ticket.Tickets or None (mctl/ticket.py, D132): one-time tickets for opening another node signed in
        self.leases = None        # lease.Leases or None (mctl/lease.py, D132 slice 4b): the lease on carried devices, pokes, the 24 hour lapse
        self.request = threading.local()    # what the server knows about the request being handled on this thread: .secure
        self._last_play = None    # the body of the last play of Source 1 (a clip, a pad, a list...), in memory only, never saved: Play after Stop
        self._last_play_mark = None    # the count of wishes (transitions.generation) when that play was taken: still the same, nothing newer came
        self.capture = None       # Capture or None (live input from a USB capture device)
        self.thumbs = None        # thumbs.Thumbs or None (D166): the pictures of clips and stills; set in server.build
        self.clipcheck = None     # clipcheck.ClipCheck or None (D180): the look at a clip after its upload; set in server.build
        self.ndi = None           # ndi.Input or None (the NDI helper's client; D62)
        self.ndisc = None         # ndiscovery.Manager or None (the NDI discovery server's supervisor; D85)
        self._ndi_loading = threading.local()     # .on while this thread loads the NDI pipe itself
        self._ndi_refused = None  # {"id", "message"}: the last refusal of a pad's NDI source, for the pads
        self._ndi_job, self._ndi_job_lock = None, threading.Lock()      # a controller's press of an NDI pad, connecting (a leaf: held only to start it)
        self._import = {}         # the USB copy running or last run
        self._import_lock = threading.Lock()
        self._care_busy = None    # "an import" or "a factory reset" while boxcare runs one (set and read under _import_lock)
        from . import mapper as mapper_mod
        self.mapper = mapper_mod.Engine(self)
        from . import raster as raster_mod
        self.raster = raster_mod
        self.graphics = raster_mod.Store(      # the logos people upload (D129): the helper's PNGs, beside settings.json
            os.environ.get("NXLX_GRAPHICS_DIR") or os.path.join(
                os.path.dirname(getattr(settings, "path", "") or "") or os.path.dirname(os.path.realpath(media_dir)), "graphics"),
            valid_name, raster_mod.Client(), free_space=lambda: self._free_space())
        from . import overlay as overlay_mod
        self.masks = overlay_mod.Masks(self)                       # the masks over the video, combined in a worker (D100)
        from . import graphics as graphics_mod
        self.gfx = graphics_mod.Graphics(self, log=lambda line: self.log(line))     # text and logos on the screen, built in a worker (D129)
        from . import shaderlive as shaders_mod, vibes as vibes_mod
        self.shaders = shaders_mod.LiveEngine(self)                 # ISF shader sources (see shaders.py, shaderlive.py)
        self.vibes = vibes_mod.Vibes(self, self.shaders)            # the endless rotation; its thread starts on demand
        from . import effects as effects_mod
        self.effects = effects_mod.Effects(self)                    # ISF filters over what plays (see effects.py)
        from . import fxchain
        self.chains = fxchain.Chains(self)                          # chains of effects on the New renderer (D106 step b)
        from . import strobe as strobe_mod
        self.strobe = strobe_mod.Strobe(self)                       # the hold-to-strobe flash (see strobe.py); its watcher starts on demand
        from . import health as health_mod
        self.health = health_mod.Health(self, getattr(player, "rundir", paths.WEB_DIR))     # checks start in server.build
        from . import sync as sync_mod
        self.sync = sync_mod.SyncManager(self, settings)            # started by server.build
        from . import heartbeat as heartbeat_mod
        self.heartbeat = heartbeat_mod.Heartbeat(settings, player_running=self._player_running, log=lambda line: self.log(line))   # started by server.build (J-057)
        from . import support as support_mod
        self.support = support_mod.SupportManager(settings, auth, None,      # the helper client is set by server.build
                                                  networks_in_use=self._support_clash_networks)
        from . import render as render_mod
        self.render = render_mod.Bridge(nets=self._render_nets, tunnel=lambda: self.support.network(),
                                        log=lambda line: self.log(line))           # render nodes (D94)
        from . import soundout as soundout_mod
        self.sound = soundout_mod.Sound(self, log=lambda line: self.log(line))      # sound reactivity (D96)
        from . import projector as projector_mod
        self.projectors = projector_mod.Monitor(self, log=lambda line: self.log(line))    # started by server.build and the module switch
        self.dmx = None           # DmxManager or None
        self.midi = None          # MidiManager or None
        from . import room as room_mod
        self.room = room_mod.Room(self, log=lambda line: self.log(line))     # groups, scenes and the Room screen (see room.py)
        from . import boxcare as boxcare_mod
        self.boxcare = boxcare_mod.BoxCare(self)                   # settings export and import, diagnostics, factory reset
        # The screen's mode (D90): the setting beside settings.json, the player's report beside its socket.
        player_dir = os.path.dirname(getattr(player, "socket_path", "") or "") or paths.player_dir()
        self.screen = screenmode.Screen(self, settings, os.path.dirname(getattr(settings, "path", "") or "") or ".",
                                        player_dir, log=lambda line: self.log(line))
        # Which program draws (D95): classic mpv or mctl-render; the wish beside settings.json, the report beside the socket.
        from . import renderer as renderer_mod
        self.renderer = renderer_mod.Renderer(self, settings, os.path.dirname(getattr(settings, "path", "") or "") or ".",
                                              player_dir, log=lambda line: self.log(line))
        # Show stats on output (D133): a debugging overlay the Owner turns on. Its state is this object's memory and nothing else.
        from . import statsoverlay
        self.stats = statsoverlay.StatsOverlay(self, log=lambda line: self.log(line))

    # --- helpers -------------------------------------------------------
    # The picture's level: one rule for everything that loads something (a clip by a cut, a dip or a blend, a list, a
    # stream, a live input, the test pattern, a generator). It notes the fader's mark when it is asked for
    # (`_level_mark`) and, when its load is done, sets the level to what the mix says only if nobody has taken the
    # fader since (`_show_level(mark)`): every wish for a level takes the fader, so A WISH FOR THE LEVEL THAT WAS MADE
    # AFTER THE TAP WINS, however long the load took, and the label and the level never disagree. A fade that was
    # already running at the tap is older than the tap and is ended by it, when the load is done and not before.
    def _player_lock(self):
        """The player's own lock (Player._lock), or a stand-in for a player that has none (tests)."""
        return getattr(self.player, "_lock", None) or locks.make("player")

    def _level_mark(self):
        mark = getattr(self.fader, "mark", None)
        return mark() if mark else None

    def _as_newest(self, why, fn, *args, ready=None):
        """Another way of playing, a Stop, a Next: this is the newest wish from now on, and its own change of what
        plays is ONE STEP with that under the player's lock. A clip that is still on its way (its still is being
        taken, it waits its turn, its dip goes down) loads nothing after it, and a play that is asked for after it
        comes after it: an older wish's change can never land on a newer wish's picture. The still of a transition
        goes too (the player's brightness does not reach it). Returns what `fn` returned.
        `ready`, if given, is asked under the same lock before anything is ended: False means this wish was
        overtaken while it was being prepared (an NDI source that took seconds to connect), nothing is done, and
        OVERTAKEN is returned."""
        with self._player_lock():
            if ready is not None and not ready():
                return OVERTAKEN
            self.transitions.end(why, newer=True)
            return self._player_call(fn, *args)

    def _level_back(self, mark=None):
        """After a Stop, or for a dip whose clip did not load: the picture must not stay at the dark a way down had
        reached (the mix says 100 and the next shader would come up black). The fader is taken and the level put
        back to what the mix says. Not after the operator's own Fade out, which Stop never undid, looked at inside
        the lock a level is written under; and, with `mark`, not if anybody has taken the fader since it."""
        with self._levels():
            if getattr(self.fader, "label", None) == "out" or (mark is not None and not self.fader.current(mark)):
                return False
            token = self.fader.cancel()
            landed = self._apply_opacity(0 if self.mix["blackout"] else self.mix["opacity"])
        if landed is False:
            self._level_again(token)
        return True

    LEVEL_RETRY = 0.5               # seconds between tries of a level that did not land
    LEVEL_RETRY_FOR = 30.0          # and for how long

    def _level_again(self, token):
        """A level that did not land (the player stalled for one timeout: mctl.player raised and _apply_opacity said
        False). Since D173 darkens before a start, a lost give-back or a lost last step of a rise would leave the
        screen at 0 until the next wish for a level. So it is written again every LEVEL_RETRY seconds, for up to
        LEVEL_RETRY_FOR, on a thread of its own, until it lands or somebody takes the fader since `token` (then that
        newer wish stands). No lock is held while it waits; each try is one write under `_levels`."""
        current = getattr(self.fader, "current", None)
        if current is None or token is None:
            return

        def again():
            until = time.monotonic() + self.LEVEL_RETRY_FOR
            while time.monotonic() < until:
                time.sleep(self.LEVEL_RETRY)
                with self._levels():
                    if not current(token) or getattr(self.fader, "label", None) == "out":
                        return
                    if self._apply_opacity(0 if self.mix["blackout"] else self.mix["opacity"]) is not False:
                        return
        threading.Thread(target=again, name="level-again", daemon=True).start()

    def _stop_screen(self, clear=None):
        """Stop: the newest wish and the clearing of the screen as one step (see _as_newest), with the fader taken
        between the two, unless the operator's Fade out is on (Stop never undid that). Taken after the generation
        has moved, so a clip whose way down this cuts short finds itself overtaken, and before the screen is cleared,
        so that clip's own putting-back of the level cannot show the old picture at full for a moment. The level
        goes back to what the mix says after the screen is cleared, and only if nobody has taken the fader since
        (a Fade out that comes at this moment is newer than the Stop)."""
        mark = None
        try:
            with self._player_lock():
                self.transitions.end("Stop", newer=True)
                with self._levels():
                    if getattr(self.fader, "label", None) != "out":
                        mark = self.fader.cancel()
                self._player_call(clear or self.player.clear)
        finally:
            if mark is not None:
                self._level_back(mark)

    def restore_level(self):
        """A player that has just started (the panel restarted it, or it came back by itself) shows its picture at
        its own full brightness, whatever the mix says: under a Blackout the next clip would be lit. The watcher
        that puts the overlay and the mapping back on a new player calls this: the level is written as the mix
        has it, dark under Blackout and after the operator's Fade out. The fader is not taken: a ramp that runs
        goes on from its next step, and this is nobody's wish for a level. (Found by the stress test: a load that
        leaves the level to a newer wish, as it must, left it at the new process's own.) Returns False if the
        player did not take the level (it was not up yet): the watcher then tries again on its next rounds."""
        with self._levels():
            dark = self.mix["blackout"] or getattr(self.fader, "label", None) == "out"
            return self._apply_opacity(0 if dark else self.mix["opacity"])

    def _levels(self):
        """The lock one write of the picture's level is made under (Fader.stepping): a ramp's step that was on its
        way cannot land after a level set under it."""
        return getattr(self.fader, "stepping", None) or locks.make("fader.stepping")

    def _show_level(self, mark=None, rise=False, black=None):
        """Set the picture's level to what the mix says now (dark under Blackout, the mix opacity otherwise) and
        take the fader, unless somebody has taken it since `mark` (see the rule above): then nothing is touched and
        False is returned. Without a mark it is always done. The look, the taking and the write are one step, and
        the mix is read inside it, so of two that meet the later one has the last word and reads the newer state.
        With `rise` (a shader chosen by hand or by a pad), a screen the operator had faded out comes up from black
        over half the Mix's duration, as a clip does after a Fade out, and does not jump to full. With `black` (seconds,
        from `_black_start`, asked before the load), the picture came onto an empty screen with a timed transition
        chosen: it comes up from black over that time (D173)."""
        with self._levels():
            current = getattr(self.fader, "current", None)
            if mark is not None and current is not None and not current(mark):
                return False
            if black is not None and not self.mix["blackout"] and getattr(self.fader, "ramp", None) is not None:
                self._rise_from_black(black)
                return True
            faded_out = getattr(self.fader, "label", None) == "out"
            if rise and faded_out and not self.mix["blackout"] and getattr(self.fader, "ramp", None) is not None:
                self._apply_opacity(0)
                self._ramp_up(0, self.settings.data["mix"]["duration"] / 2)
                return True
            if not self.mix["blackout"] and self._rising():
                return True             # a rise from black that runs goes on: the level never jumps to full under it (D173)
            self.fader.cancel()
            self._apply_opacity(0 if self.mix["blackout"] else self.mix["opacity"])
            return True

    _fade_asked = -1e9
    _black_rise = None              # the fader's token of the last rise from black (D173), to tell it from other ramps

    def _mix_settings(self):
        """The Mix settings as the API gives them: the transition by its name (see mctl/transitions.py for how it is
        kept), the duration, and `fallback` with the reason while the box dips instead of a crossfade."""
        mix = self.settings.data["mix"]
        out = {"transition": transitions_mod.named(mix), "duration": mix["duration"]}
        why = self.transitions.fallback() if out["transition"] in transitions_mod.STYLES else ""      # asks the player nothing
        if why and self._layered_fade(ask=False, kind=out["transition"]):
            why = ""                    # the new renderer's own takes no still, so nothing of the still's gives it up
        if why:
            out["fallback"] = why
        # a shader pad takes this transition on the New renderer (D130); where the player is known not to do that (classic
        # mpv, so every Pi 3, or a renderer from before it), it still cuts into a shader, and the Mix card says so
        fades = getattr(self.player, "shaders_fade", None)
        if fades is not None and fades() is None and time.monotonic() - self._fade_asked > 5.0:
            # not asked yet in this player process (a restart of the panel or of the player): ask once, cached per process
            # by the player; a player that is down is asked again at most every 5 seconds
            self._fade_asked = time.monotonic()
            try:
                self.player.layer_generators(ask=True)
            except Exception:
                pass
        if out["transition"] in transitions_mod.STYLES and fades is not None and fades() is False:
            out["shader_cut"] = "On this node a shader pad still arrives with a cut over a picture, whatever is chosen here; from stopped it fades in."
        return out

    def _layered_fade(self, ask=True, kind="crossfade"):
        """True where the player is mctl-render with two video layers, which draws the transition `kind` itself (D98 a
        crossfade, D111 a wipe or a slide), and what plays is a plain clip (out of a generator or a live input it
        takes D71's still, on that player too). Asked of the player once per process (Player.crossfades, Player.moves);
        a player without these questions is classic. So the status shows the still's reason for giving up whenever
        the still is what the transition would use."""
        probe = getattr(self.player, "crossfades" if kind == "crossfade" else "moves", None)
        plain = getattr(self.player, "fades_from_clip", None)
        native = getattr(self.player, "fades_native", None)
        if probe is None or plain is None:
            return False
        try:
            # a plain clip, or (D130) anything the New renderer holds a generator for: a shader no longer makes it false,
            # only a live input's pipe does
            return (plain() is True or (native is not None and native(ask) is True)) and probe(ask) is True
        except Exception:
            return False

    def _shader_fade(self):
        """(seconds, style) of the transition a shader chosen by hand takes the screen with, or None for a cut (D130).
        Only on the New renderer (Player.fades_native), with a crossfade, wipe or slide chosen, a picture on the screen to
        fade from (a live input's pipe, a Blackout, a screen faded out, a dark mix: nothing to blend from), and the style
        drawn by the renderer. Classic mpv and the Pi 3 are never asked: they cut into a shader, as D73 says."""
        mix = self.settings.data["mix"]
        kind = transitions_mod.named(mix)
        if kind not in transitions_mod.STYLES or self.mix["blackout"] or self.mix["opacity"] <= 0:
            return None
        if getattr(self.fader, "label", None) == "out":
            return None
        player = self.player
        native, moves = getattr(player, "fades_native", None), getattr(player, "moves", None)
        if native is None or moves is None or native() is not True or (kind != "crossfade" and moves() is not True):
            return None
        try:
            if not player.status().get("path"):         # nothing on the screen: the shader comes in from black
                return None
        except PlayerError:
            return None
        return float(mix["duration"]), kind

    def _screen_empty(self, status=None):
        """True when nothing is on the screen: the player does not run, or it runs with nothing loaded (after a Stop, at
        power-up: on a node the player always runs) and no shader is the picture (on the New renderer a program in a layer
        with no clip; the status names it) and no other source draws. `status` is the player's status if it was read
        already. A player that cannot say is taken to show something (the old behaviour: no fade from black)."""
        player = self.player
        try:
            st = status if status is not None else player.status()
            if not st.get("running"):
                return True
            if st.get("path") or player.ipc.request("get_property", "idle-active") is not True:
                return False
        except PlayerError:
            return False
        count = getattr(player, "sources", None)
        try:
            many = count is not None and count() > 1
        except (PlayerError, TypeError):
            return False
        if many:
            # Sources 2 and up, as the renderer says, never this process's memory: after a restart of the panel service
            # the renderer still draws what an earlier process put there (nothing takes the chains off at start). A clip
            # that plays there, or a generator in a source's first slot. Any doubt: not empty (the old cut).
            try:
                # asked directly: sources_state() stands in a row of Source 1 alone when the renderer does not answer,
                # which here would read as "nothing on Source 2"
                rows = player.ipc.request("get_property", "mctl-sources")
                shaders = player.ipc.request("get_property", "mctl-shaders")
                if not isinstance(rows, list) or not isinstance(shaders, list):
                    return False
                if any(not isinstance(r, dict) or (r.get("source") != 1 and r.get("idle") is not True) for r in rows):
                    return False
                if any(not isinstance(r, dict) or (r.get("source") != 1 and r.get("slot") == 0 and r.get("kind") == "generator"
                                                   and r.get("state") not in (None, "off")) for r in shaders):
                    return False
            except (PlayerError, TypeError, AttributeError):
                return False
        # a shader that is another source's picture (D106 step d): the chains' own record, read without its lock (a copy of
        # the keys; the lock is taken before the player's elsewhere, and this may be asked under the shader engine's)
        held = getattr(getattr(self, "chains", None), "on", None)
        try:
            if isinstance(held, dict) and any(k[0] != 1 and k[1] == 0 for k in list(held)):
                return False
        except (TypeError, IndexError, RuntimeError):
            return False
        return True

    def screen_quiet_for_pictures(self):
        """True only when the player says nothing is on the screen, the gate of the shader pictures (D181): see
        thumbs.screen_quiet, one connection with a short wait; any doubt is False. Not `_screen_empty`, which the fades
        from black (D173) use and which takes a player that cannot be reached as an empty screen."""
        from . import thumbs as thumbs_mod
        return thumbs_mod.screen_quiet(self.player.ipc.batch)

    def _black_start(self, status=None):
        """Seconds over which a new picture comes up from black, or None (D173). With a Crossfade, a wipe or a slide
        chosen and nothing on the screen (stopped, black, at power-up) there is nothing to blend from: the clip, the
        shader or the list fades in from black over the Mix's duration instead of popping in. Not under Blackout, at
        opacity 0, or after the operator's Fade out (that has its own way up, half the duration, as the dip's). A Dip
        from black keeps its way up; a Cut stays a cut. Every way of starting a picture on Source 1 asks this: a clip
        or a pad (Api._play_one), a shader or a shader pad (Engine.show), a list, a slideshow or a preset (_start_list)."""
        mix = self.settings.data["mix"]
        if transitions_mod.named(mix) not in transitions_mod.STYLES:
            return None
        if self.mix["blackout"] or self.mix["opacity"] <= 0 or getattr(self.fader, "label", None) == "out":
            return None
        if getattr(self.fader, "ramp", None) is None:
            return None
        return float(mix["duration"]) if self._screen_empty(status) else None

    def _darken(self, mark=None):
        """Before a picture that will come up from black (`_black_start`) is loaded: the fader is taken and the level
        goes to 0 while the screen is still empty, so the first frame is not drawn at the old level for a moment, and a
        Fade in that was running over the black screen cannot lift the level before the picture is there and then see
        it drop to 0 (it ends here; the rise after the load brings the picture up instead). Nothing is done if somebody
        has taken the fader since `mark`: None. Else the token of this taking, which the level's own wish after the load
        is asked with (`_show_level(token, black=...)`), so a wish for the level made after this one still wins. A load
        that then does not happen puts the level back (`_level_back(token)`)."""
        with self._levels():
            current = getattr(self.fader, "current", None)
            if mark is not None and current is not None and not current(mark):
                return None
            token = self.fader.cancel()
            self._apply_opacity(0)
            return token

    def _rise_from_black(self, seconds):
        """(under `_levels`) The rise of a picture that came onto an empty screen (D173): from 0 to the Mix opacity over
        `seconds`, labelled "in" as a Fade in is, so the one fade button turns round from where the level is."""
        self._apply_opacity(0)
        self._black_rise = self._ramp_up(0, seconds, label="in")

    def _ramp_up(self, start, seconds, label=None):
        """(under `_levels`) A ramp of the level up to the Mix opacity whose last step, if it does not land (the player
        stalled for one timeout), is written again by `_level_again`: the level never stays short of what the mix
        says with nothing raising it. Returns the ramp's token."""
        return self.fader.ramp(start, self.mix["opacity"], seconds, label=label, missed=self._level_again)

    FIRST_FRAME_WAIT = transitions_mod.FIRST_FRAME     # seconds a live source's rise from black waits for its first frame at most

    def _drawn(self):
        """True once the player draws a picture of what it was given (its first frame), or when it cannot say (then the
        rise is not held back), or when it has gone idle (the source ended: the level comes back). False while it still
        opens or waits for a pipe (`seeking` true, or `time-pos` unavailable and not idle): the signals D71's still waits on
        (Transitions._first_frame), read more leniently, since here a wrong "not yet" only holds a level back."""
        ipc = self.player.ipc
        try:
            t = ipc.request("get_property", "time-pos")
            if isinstance(t, (int, float)) and not isinstance(t, bool):
                return ipc.request("get_property", "seeking") is not True
        except PlayerError as e:
            if "unavailable" not in str(e):
                return True
        try:
            return ipc.request("get_property", "idle-active") is not False
        except PlayerError:
            return True

    def _live_rise(self, token, black, mark):
        """After a live source was loaded (a stream, the capture input, an NDI source): the level as the one rule has
        it, and onto an empty screen (`token` from `_darken`, D173) the rise from black, begun when the player draws
        the source's first frame (at most FIRST_FRAME_WAIT seconds later) on a thread of its own, so the call answers
        at once. A wish for the level made meanwhile (Blackout, the Opacity slider, a fade, a Stop) has taken the
        fader and stands: the rise is then not begun. While it waits the fader says "in" at 0, so the one fade button
        reads the screen as coming up from black and turns it into a fade out from 0: the screen stays dark, and the
        rise is not begun. Whatever goes wrong on the thread, the level is given back (`_level_back`), never left at 0."""
        if token is None:
            self._show_level(mark)
            return
        hold = getattr(self.fader, "hold", None)
        if hold is not None:
            hold(token, "in", 0)

        def later():
            try:
                until = time.monotonic() + self.FIRST_FRAME_WAIT
                while time.monotonic() < until and getattr(self.fader, "current", lambda t: True)(token):
                    try:
                        if self._drawn():
                            break
                    except Exception:
                        break
                    time.sleep(0.05)
                self._show_level(token, black=black)
            except BaseException:
                self._level_back(token)
                raise
        threading.Thread(target=later, name="live-rise", daemon=True).start()

    def _rising(self):
        """True while the last rise from black runs and nobody has taken the fader since."""
        token, current = self._black_rise, getattr(self.fader, "current", None)
        return token is not None and current is not None and current(token) and getattr(self.fader, "label", None) == "in"

    def _apply_opacity(self, percent):
        try:
            self.player.opacity(round(min(100, max(0, percent)) * 2.55))
            return True
        except PlayerError:
            return False

    @property
    def media_dir(self):
        """The media folder now: the media folder on the node's own media drive while it is mounted, else the folder the
        node was started with (the SD card's), D143. Read again on every use, so pulling the stick changes it."""
        chooser = self.__dict__.get("drive_chooser")
        return chooser.media_dir() if chooser is not None else self.__dict__.get("_sd_media_dir")

    @media_dir.setter
    def media_dir(self, value):
        self._sd_media_dir = value

    def media_drive_state(self):
        """{"state": none|in|checking|read-only|no-media|missing, "label", "text"}: what the panel says about the clip
        stick (D143)."""
        return self._media_now()[1]

    def _media_now(self):
        """(media folder, media drive state) read once, together: an operation that uses the folder more than once
        uses this one answer, so the stick going in or out halfway cannot split it between two folders."""
        chooser = self.__dict__.get("drive_chooser")
        if chooser is None:
            return self.__dict__.get("_sd_media_dir"), {"state": "none", "label": None, "text": ""}
        return chooser.choose()

    def media_drive_claimed(self):
        chooser = self.__dict__.get("drive_chooser")
        return chooser is not None and chooser.claimed()

    def is_drive_root(self, root):
        """True when `root` is the media folder of the node's media drive (D152): its files are in folders."""
        chooser = self.__dict__.get("drive_chooser")
        return bool(chooser is not None and root and os.path.realpath(root) == chooser.bind_dir)

    def _drive_folder(self, root, folder):
        """The path of one folder of the media drive, only when `root` is the drive's media folder and the folder is a
        real one (no link), else None."""
        if folder not in mediadrive.FOLDERS or not self.is_drive_root(root):
            return None
        path = os.path.join(os.path.realpath(root), folder)
        return path if not os.path.islink(path) and os.path.isdir(path) and os.path.realpath(path) == path else None

    def drive_folder(self, folder):
        """The path of one folder of the media drive now (loops, movies, stills, logos, shaders), or None when no drive
        is in."""
        return self._drive_folder(self.media_dir, folder)

    def resolve_media(self, name, root=None):
        """A media file by name, guaranteed to live inside the media folder (`root`, resolved, when the caller holds one).
        On a media drive the name is "folder/name" (D152) and the file lives in that folder of the drive. A plain name
        (a pad, a schedule entry or an old client from before the drive had folders) is looked for in loops, then movies,
        then stills."""
        ref = split_ref(name)
        if ref is None:
            raise bad("invalid file name")
        folder, base = ref
        if not base.lower().endswith(MEDIA_EXTENSIONS):
            raise bad("not a media file")
        root = root or os.path.realpath(self.media_dir)
        if folder is not None:
            if folder not in mediadrive.PLAYABLE_FOLDERS or not base.lower().endswith(mediadrive.EXTENSIONS[folder]):
                raise bad("not a media file")
            root = self._drive_folder(root, folder)
            if root is None:
                raise ApiError(404, "file not found")
        elif self.is_drive_root(root):
            found = self._plain_on_drive(root, base)
            if found is None:
                raise ApiError(404, "file not found")
            return found
        path = os.path.realpath(os.path.join(root, base))
        if os.path.dirname(path) != root or not os.path.isfile(path):
            raise ApiError(404, "file not found")
        return path

    PLAIN_FOLDERS = ("loops", "movies", "stills")      # where a name with no folder is looked for on a media drive

    def _plain_on_drive(self, root, base):
        """The real path of the plain name `base` in the first of loops, movies and stills that holds it, or None."""
        for folder in self.PLAIN_FOLDERS:
            where = self._drive_folder(root, folder)
            if where is None or not base.lower().endswith(mediadrive.EXTENSIONS[folder]):
                continue
            path = os.path.realpath(os.path.join(where, base))
            if os.path.dirname(path) == where and os.path.isfile(path):
                return path
        return None

    def usb_drives(self):
        """Media files at the top level of each mounted USB drive: [{"drive": label, "files": [{"name", "size"}]}].
        The drive is untrusted and can hold any number of files, so the scan stops after USB_SCAN_LIMIT entries and the
        result is kept for a few seconds instead of being rebuilt for every request."""
        now = time.monotonic()
        if now - self._usb_cache[0] < USB_CACHE_SECONDS:
            return self._usb_cache[1]
        out = []
        try:
            labels = sorted(os.listdir(self.usb_root))[:16]
        except OSError:
            labels = []
        for label in labels:
            base = os.path.join(self.usb_root, label)
            if not _usb_label_ok(label) or os.path.islink(base) or not os.path.isdir(base):
                continue
            files, seen = [], 0
            try:
                with os.scandir(base) as it:
                    for e in it:
                        seen += 1
                        if seen > USB_SCAN_LIMIT:
                            break
                        if (e.name.startswith(".") or not e.name.lower().endswith(MEDIA_EXTENSIONS) or not valid_name(e.name)
                                or e.is_symlink() or not e.is_file()):
                            continue
                        files.append({"name": e.name, "size": e.stat().st_size})
            except OSError:
                continue
            files.sort(key=lambda f: f["name"].lower())
            out.append({"drive": label, "files": files[:200], "truncated": seen > USB_SCAN_LIMIT or len(files) > 200})
        self._usb_cache = (now, out)
        return out

    def resolve_usb(self, ref):
        """A media file on a mounted USB drive, given as 'LABEL/name.mp4'; never a path outside that drive's folder."""
        parts = ref.split("/") if isinstance(ref, str) else []
        if len(parts) != 2 or not _usb_label_ok(parts[0]) or not valid_name(parts[1]) or not parts[1].lower().endswith(MEDIA_EXTENSIONS):
            raise bad("invalid USB file")
        root = os.path.realpath(self.usb_root)
        base = os.path.join(root, parts[0])
        path = os.path.join(base, parts[1])
        if (os.path.islink(base) or os.path.islink(path) or os.path.realpath(base) != base
                or os.path.dirname(os.path.realpath(path)) != base or not os.path.isfile(path)):
            raise ApiError(404, "file not found on the USB drive")
        return path

    def media_list(self, root=None):
        """The names of the media files of the media folder. On a media drive: "folder/name" for each file of loops,
        movies, stills and logos (a PNG; an SVG is laid over the picture, not played)."""
        root = root or self.media_dir
        if self.is_drive_root(root):
            return [g_name for g in self._drive_groups(root) if g["id"] in mediadrive.PLAYABLE_FOLDERS
                    for g_name in (f["name"] for f in g["files"]) if g_name.lower().endswith(MEDIA_EXTENSIONS)]
        try:
            names = sorted(n for n in os.listdir(root)
                           if not n.startswith(".") and n.lower().endswith(MEDIA_EXTENSIONS)
                           and os.path.isfile(os.path.join(root, n)))
        except OSError:
            names = []
        return names

    DRIVE_FOLDER_LIMIT = 500          # files shown per folder of a media drive

    def _drive_groups(self, root):
        """[{"id", "title", "files": [{"name": "loops/a.mp4", "label": "a.mp4", "size", "modified"}], "truncated"}] for the
        five folders of the media drive, in order. The drive is untrusted: each folder is read at most USB_SCAN_LIMIT
        entries deep, only plain files of the folder's own types are listed, and nothing outside media/ is looked at. A
        shader carries "error" (the reason it is refused, or None): the same check as an import."""
        groups = []
        for folder in mediadrive.FOLDERS:
            base = self._drive_folder(root, folder)
            files, seen = [], 0
            if base is not None:
                try:
                    with os.scandir(base) as it:
                        for e in it:
                            seen += 1
                            if seen > USB_SCAN_LIMIT:
                                break
                            if (e.name.startswith(".") or not e.name.lower().endswith(mediadrive.EXTENSIONS[folder]) or not valid_name(e.name)
                                    or e.is_symlink() or not e.is_file()):
                                continue
                            try:
                                st = e.stat()
                            except OSError:
                                continue
                            files.append({"name": folder + "/" + e.name, "label": e.name, "size": st.st_size, "modified": int(st.st_mtime)})
                except OSError:
                    pass
            files.sort(key=lambda f: f["label"].lower())
            shown = files[:self.DRIVE_FOLDER_LIMIT]            # cut first: only what is shown is checked (the check cache holds more)
            if folder == "shaders":
                for item in shown:
                    item["error"] = self.shaders.drive_error(os.path.join(base, item["label"]))
                    item["unplayable"] = self.shaders.unplayable_reason(item["label"])
            groups.append({"id": folder, "title": mediadrive.TITLES[folder], "files": shown,
                           "truncated": seen > USB_SCAN_LIMIT or len(files) > self.DRIVE_FOLDER_LIMIT})
        return groups

    PLAYER_LOADS = ("play", "play_pipe", "clear")

    def _player_call(self, fn, *args):
        # Whatever loads or clears the player first makes a still-connecting NDI source worthless, and waits while
        # an NDI play is in the middle of loading its pipe (ndi.Input.screen), so the later choice always stays.
        if (self.ndi is not None and getattr(fn, "__self__", None) is self.player and getattr(fn, "__name__", "") in self.PLAYER_LOADS
                and not getattr(self._ndi_loading, "on", False)):
            self.ndi.cancel()
        try:
            return fn(*args)
        except PlayerError as e:
            raise ApiError(503, str(e))

    # --- handlers ------------------------------------------------------
    def hello(self, body, device, client):
        """What an unpaired stranger may learn: the name, whether this caller is paired, the board, whether it came
        through the support tunnel; and, while "Owner access only over the secure connection" bites, that fact and
        the https address, so the pairing page does not send an owner code over plain http (D81; review of #122, M2)."""
        out = {"name": "nxlx.mastercontrol", "paired": bool(device), "board": self.board["kind"],
               "remote": self.support.is_remote(client)}
        out["ask"] = self.asks.offered() and not out["remote"]       # Ask to join is offered (D176): an Owner's switch, not stopped for a while
        box = getattr(self, "https", None)
        if box is not None and box.effective():
            out["owner_https_only"] = True
            out["https"] = box.https_address()
        return out

    def pair(self, body, device, client):
        box = getattr(self, "https", None)
        # (plain http while owner access is https-only: the PIN is not taken here. A 6 digit PIN looks like a code, so
        # it reaches the node; the right one is then replaced at once, D174, and the answer names the https address)
        pin_here = box is None or box.pin_allowed(getattr(self.request, "secure", False))
        try:
            token, dev = self.auth.pair(str(body.get("pin", "")), str(body.get("name", "device")), client, pin_here=pin_here)
        except auth_mod.PinNotHere as e:
            self.event("signin", "A sign-in was refused: the PIN came over plain http. The node made a new PIN.", who=client)
            self.log("nxlx-web: the owner PIN came over plain http from %s while owner access is https-only; a new PIN was made" % client)
            if self.on_pin:
                self.on_pin(self.auth.current_pin)
            err = ApiError(403, "%s: open %s and pair there with the new PIN" % (e, box.https_address()))
            err.extra = {"https": box.https_address(), "pin_replaced": True}
            raise err
        except auth_mod.TooManyDevices as e:
            self.event("signin", "A sign-in was refused: too many devices are paired.", who=client)
            raise ApiError(409, str(e))
        except AuthError as e:
            self.event("signin", "A sign-in was refused: %s." % e, who=client)
            raise ApiError(429 if e.retry_after else 403, str(e), e.retry_after)
        self.controller_codes.used()       # if it was the code shown from a controller, it leaves the display now
        self._recovery_used(dev, client)
        out = {"device": dev, "token": token}
        zone = self._first_pairing_zone(dev, body, client)
        if zone:
            out["timezone"] = zone
        return out

    # --- Ask to join (D176, mctl/asktojoin.py) ----------------------------------------------------
    # The asker's three routes take no login (it has none yet) and hold the request only by its secret; the Owner's two
    # are the Owner's. Every /api/access route is refused through the support tunnel (support.REMOTE_DENY_PREFIX), and
    # an Owner's request over plain http while owner access is https-only is refused by the gate (D79).
    ASK_ROLE_WORDS = {"view": "Guest", "live": "Operator", "full": "Owner"}

    def _ask_owner_ok(self, secure):
        """May an Owner be let in for a request made on a connection of this kind: where the PIN would be taken (D79)."""
        box = getattr(self, "https", None)
        return box is None or box.pin_allowed(bool(secure))

    def _ask_secure(self):
        return bool(getattr(self.request, "secure", False))

    def ask_join(self, body, device, client):
        """POST /api/access/ask {"name", "tz"?}: a device that is not paired asks an Owner to let it in. Answers the number
        both screens show, how long the request lives and the request secret (in the body only)."""
        if device is not None:
            raise ApiError(409, "this device is paired already")
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        name = body.get("name", "")
        if not isinstance(name, str) or len(name) > 200:
            raise bad("send the device's name (at most 40 characters are kept)")
        try:
            secret, view = self.asks.ask(name, getattr(self.request, "agent", ""), client, self._ask_secure(), body.get("tz"))
        except asktojoin_mod.AskOff as e:
            raise ApiError(403, str(e), e.retry_after)
        except asktojoin_mod.AskLimit as e:
            self.event("signin", "A request to join was refused: %s." % e, who=client)
            raise ApiError(429, str(e), e.retry_after)
        self.event("signin", "A device asked to join: %s." % view["name"], who=client)
        self.log("nxlx-web: ask to join: %s asked from %s (%s), number %02d"
                 % (json.dumps(view["name"]), client, "https" if self._ask_secure() else "http", view["number"]))
        return dict(view, secret=secret)

    def ask_wait(self, body, device, client):
        """POST /api/access/ask/wait {"secret"}: how the request stands. Once an Owner let it in: the new device's token,
        once, on a connection of the kind the request was made on (the server sets the cookie, as for a pairing)."""
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        try:
            out = self.asks.wait(body.get("secret"), self._ask_secure())
        except asktojoin_mod.AskGone as e:
            raise ApiError(404, str(e))
        except AuthError as e:
            raise ApiError(403, str(e))
        if out.get("token"):
            dev = out["device"]
            self.event("signin", "%s joined as %s, let in by %s." % (dev["name"], policy.NAMES.get(dev["role"], dev["role"]), out["by"]), who=client)
            self.log("nxlx-web: ask to join: device %s (%s) collected its token from %s" % (dev["id"], json.dumps(dev["name"]), client))
            result = {"state": "let in", "device": dev, "token": out["token"]}
            zone = self._first_pairing_zone(dev, {"tz": out.get("tz")}, client)
            if zone:
                result["timezone"] = zone
            return result
        return out

    def ask_cancel(self, body, device, client):
        """POST /api/access/ask/cancel {"secret"}: the asker gives up."""
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        gone = self.asks.cancel(body.get("secret"))
        if gone:
            self.log("nxlx-web: ask to join: %s from %s cancelled its request" % (json.dumps(gone["name"]), client))
        return {"cancelled": bool(gone)}

    def ask_answer(self, body, device, client):
        """POST /api/access/asks/answer {"id", "answer": "view" | "live" | "full" | "refuse"}: the Owner's. Only this makes
        the device. Answers how it went and the requests that still wait."""
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        box = getattr(self, "https", None)
        if box is not None and box.effective() and not self._ask_secure():        # (the gate refuses this already, D79)
            raise ApiError(403, "owner access is only over the secure connection: open %s" % box.https_address())
        if not isinstance(body.get("id"), str) or body.get("answer") not in ("view", "live", "full", "refuse") or len(body) != 2:
            raise bad("send id and answer (view, live, full or refuse)")
        try:
            out = self.asks.answer(body["id"], body["answer"], device, check=lambda: self._still_paired(device))
        except asktojoin_mod.AskAnswered as e:
            err = ApiError(409, str(e))
            err.extra = {"done": {k: v for k, v in (e.how or {}).items() if k != "at"}}
            raise err
        except asktojoin_mod.AskGone as e:
            raise ApiError(404, str(e))
        except auth_mod.NotPaired as e:
            raise ApiError(401, str(e))
        except auth_mod.TooManyDevices as e:
            raise ApiError(409, str(e))
        except AuthError as e:
            raise ApiError(403, str(e))
        name = json.dumps(out["name"])
        if out["how"] == "refused":
            self.event("signin", "%s refused a request to join from %s." % (out["by"], out["name"]), who=out["client"])
            self.log("nxlx-web: ask to join: %s from %s refused by device %s" % (name, out["client"], device.get("id")))
        else:
            self.event("signin", "%s let %s in as %s." % (out["by"], out["name"], self.ASK_ROLE_WORDS[out["role"]]), who=out["client"])
            self.log("nxlx-web: ask to join: %s from %s let in as %s by device %s; new device %s"
                     % (name, out["client"], out["role"], device.get("id"), out["device"]["id"]))
        done = {k: out[k] for k in ("how", "name", "by") if k in out}
        if "role" in out:
            done["role"] = out["role"]
        return {"done": done, "asks": self.asks.for_owners()}

    def ask_switch(self, body, device, client):
        """POST /api/access/asks/switch {"on": true | false}: the Owner's switch for Ask to join (off unless switched on)."""
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        if set(body) != {"on"} or not isinstance(body.get("on"), bool):
            raise bad('send "on": true or false')
        try:
            on = self.asks.set_enabled(body["on"])
        except OSError as e:
            raise ApiError(500, "could not save: %s" % (e.strerror or e))
        self.log("nxlx-web: ask to join switched %s by device %s (from %s)" % ("on" if on else "off", device.get("id"), client))
        return dict(self._access_state(device), asks=self.asks.for_owners())

    def ask_pause(self, body, device, client):
        """POST /api/access/asks/pause {}: an Owner's "Stop requests: 15 min". The waiting requests end, and the node
        takes no new one for asktojoin.PAUSE_SECONDS; then it takes them again by itself."""
        if self.through_support(device, client):
            raise ApiError(403, "this cannot be done through remote support; ask someone at the studio")
        if body:
            raise bad("send nothing")
        left = self.asks.pause(by=(device or {}).get("name"))
        self.event("signin", "%s stopped requests to join for %d minutes." % (device.get("name") or "An Owner", left // 60))
        self.log("nxlx-web: ask to join stopped for %d s by device %s (from %s)" % (left, device.get("id"), client))
        return {"paused": left, "asks": self.asks.for_owners()}

    # --- the time zone (J-129) ----------------------------------------------------------------
    _zones = None            # the list the Owner's picker shows: read once from the zoneinfo folder

    def zone_confirmed(self):
        z = self.settings.data.get("timezone")
        return isinstance(z, dict) and z.get("confirmed") is True

    def node_zone(self):
        """The IANA name the node is on: what /etc/localtime says, else what the helper reports."""
        name = tz_mod.current_name()
        if name:
            return name
        try:
            return self._sysd({"cmd": "timezone"}).get("timezone")
        except ApiError:
            return None

    def _zone_confirm(self, how):
        """Remember that an Owner's word is behind the zone. Returns None, or a sentence when it could not be saved."""
        try:
            with self.settings.lock:
                self.settings.data["timezone"] = {"confirmed": True, "how": how}
                self.settings.save()
            return None
        except Exception as e:
            self.log("nxlx-web: the time zone choice was not saved: %s" % e)
            return "The zone is set, but the node could not save that it was confirmed, so a later pairing may offer to change it."

    def _zone_apply(self, zone, how):
        """Set the zone through the helper (which reads it back and refuses on a mismatch: an ApiError), let this process
        see it, and remember it. Returns None, or a sentence about what could not be saved."""
        self._sysd({"cmd": "set_timezone", "zone": zone})
        if hasattr(time, "tzset"):
            time.tzset()
        warning = self._zone_confirm(how)
        self.log("nxlx-web: time zone set to %s (%s)" % (zone, how))
        return warning

    def _first_pairing_zone(self, dev, body, client):
        """The first Owner to pair on a node that is new in every way (still on UTC, no zone confirmed, no other Owner
        device, no schedule entry) sets the zone to the browser's own. Never from a guest or an operator, never over remote
        support, and a failure never stops the pairing. Returns {"zone", "was"} (and "warning") when it set one, {"error"}
        when it tried and the zone is not as asked, None when it did not try. A node that has Owners or entries already is
        only offered the change, by the bar (J-129)."""
        try:
            zone = body.get("tz")
            if (not isinstance(dev, dict) or dev.get("role") != "full" or self.support.is_remote(client) or self.sysd is None
                    or self.zone_confirmed() or not tz_mod.valid_zone(zone)):
                return None
            with self.settings.lock:
                others = [d for d in self.settings.data.get("devices", []) if isinstance(d, dict) and d.get("role") == "full" and d.get("id") != dev.get("id")]
                entries = (self.settings.data.get("schedule") or {}).get("entries") or []
            if others or entries:
                return None
            was = self.node_zone()
            if not tz_mod.is_utc(was) or tz_mod.is_utc(zone):
                return None
        except Exception as e:
            self.log("nxlx-web: the time zone was not looked at pairing: %s" % e)
            return None
        try:
            warning = self._zone_apply(zone, "first pairing")
        except ApiError as e:
            self.log("nxlx-web: the time zone was not set at pairing: %s" % e)
            return {"error": "The node's time zone could not be set to %s: %s" % (zone, getattr(e, "message", e))}
        except Exception as e:             # a failure here never stops the pairing
            self.log("nxlx-web: the time zone was not set at pairing: %s" % e)
            return {"error": "The node's time zone could not be set to %s." % zone}
        out = {"zone": zone, "was": was}
        if warning:
            out["warning"] = warning
        return out

    def get_timezone(self, body, device, client):
        if Api._zones is None:
            Api._zones = tz_mod.zones()
        t = time.time()
        return {"zone": self.node_zone(), "confirmed": self.zone_confirmed(), "can_set": self.sysd is not None,
                "now": int(t), "offset_minutes": time.localtime(t).tm_gmtoff // 60, "zones": Api._zones}

    def set_timezone(self, body, device, client):
        """The Owner sets the node's zone, or says the one it is on is right ({"keep": true}). Never over remote support."""
        if self.through_support(device, client):
            raise ApiError(403, "the time zone is set from the studio, not through remote support")
        if body.get("keep") is True:
            warning = self._zone_confirm("kept")
            return dict(self.get_timezone({}, device, client), **({"warning": warning} if warning else {}))
        zone = body.get("zone")
        if not tz_mod.valid_zone(zone):
            raise bad("zone must be the name of a time zone, like America/Regina")
        warning = self._zone_apply(zone, "owner")
        return dict(self.get_timezone({}, device, client), **({"warning": warning} if warning else {}))

    # --- the daily heartbeat (J-057, D149, mctl/heartbeat.py) ----------------------------------
    HEARTBEAT_REMOTE = "the heartbeat address is set from the studio, not through remote support"

    def _player_running(self):
        try:
            return bool(self.player.status().get("running"))
        except Exception:
            return True                 # not knowing is not "down": a service must not be told of a failure that was not seen

    def get_heartbeat(self, body, device, client):
        """The Owner's heartbeat setting and the last ping, the address only masked. A support session of the Owner's role may read it."""
        return self.heartbeat.status()

    def set_heartbeat(self, body, device, client):
        """{"on"?, "url"?, "minutes"?, "fail"?}: what is sent is merged into what is kept and checked as a whole. An empty url forgets it.
        The Owner's, and never through remote support."""
        from . import heartbeat as heartbeat_mod
        if self.through_support(device, client):
            self.support.refused(device, "heartbeat")
            raise ApiError(403, self.HEARTBEAT_REMOTE)
        if not isinstance(body, dict) or not body or set(body) - set(heartbeat_mod.DEFAULT):
            raise bad("send any of on, url, minutes and fail")
        new = dict(self.heartbeat.config())
        new.update(body)
        if "url" in body and body["url"] == "":
            new["on"] = False if "on" not in body else new["on"]      # forgetting the address switches it off, unless the same request says on (and then fails below)
        try:
            new = heartbeat_mod.form(new)
        except heartbeat_mod.HeartbeatError as e:
            raise bad(str(e))
        try:
            self.heartbeat.save(new)
        except OSError as e:
            raise ApiError(500, "the setting could not be saved: %s" % (e.strerror or e))
        self.log("nxlx-web: heartbeat %s, every %d minutes, by device %s (%s) from %s" % (
            "on" if new["on"] else "off", new["minutes"], (device or {}).get("id"), (device or {}).get("role"), client))
        return self.heartbeat.status()

    def heartbeat_test(self, body, device, client):
        """One ping now to the saved address, and the answer in plain words. The Owner's, and never through remote support."""
        if self.through_support(device, client):
            self.support.refused(device, "heartbeat test")
            raise ApiError(403, self.HEARTBEAT_REMOTE)
        if not self.heartbeat.config()["url"]:
            raise bad("save the check's ping address first")
        result = self.heartbeat.test()
        if result is None:
            raise ApiError(409, "a test ping is already running")
        return dict(self.heartbeat.status(), result={"ok": result["ok"], "text": result["text"]})

    def _recovery_used(self, dev, client):
        """After a pairing (D81): a recovery code was burnt (one journal line, never the code), or the PIN shown for a
        stick had its one use and leaves the display."""
        left = getattr(self.auth, "recovery_uses", {}).pop(dev["id"], None)
        if left is not None:
            self.log("nxlx-web: a recovery code was used by device %s (%s) from %s; %d left" % (dev["id"], dev["name"], client, left))
        if self.recovery is not None:
            self.recovery.used(dev)

    def session(self, body, device, client):
        """Start a session from a token (a guest link): the server sets the cookie."""
        dev = self.auth.authenticate(body.get("token"))
        if dev is None:
            raise ApiError(403, "invalid or revoked token")
        return {"device": dev, "token": body["token"]}

    def status(self, body, device, client):
        temps = hardware.temperatures()
        player = self._ndi_said(self._public_player_status(), device)
        # What the GPU last refused, for the Live page, where the pads are: a controller's tap of a shader pad
        # answers before the GPU has looked, so its refusal has no answer to ride on (D73). From the engine's own
        # record: the player is asked nothing more.
        try:
            refused = self.shaders.error if self.registry.enabled("shaders") else None
        except Exception:
            refused = None
        if isinstance(refused, dict) and refused.get("id") and refused.get("epoch") == getattr(self.player, "source_epoch", None):
            player["shader_refused"] = {"id": refused["id"], "message": refused.get("message", ""), "at": refused.get("at", "")}
        # "fade": "out" while the operator's Fade out runs and while the screen is black from it, "in" while a fade
        # in runs, else null: the one fade button flashes by it (D75). The fader's own label, read from memory.
        # "last": what the last transition did (still_ms, the kind of still and its size, steps, ...; D71, D89), from
        # memory, so that a run on a box can be read off the status.
        mix = dict(self.mix, fade=getattr(self.fader, "label", None), **self._mix_settings())
        # What a panel may offer without keeping a list of its own (D157): every transition POST /api/mix takes, by
        # its name, and the top of the volume POST /api/control takes (the bottom is 0).
        mix["transitions"] = list(transitions_mod.NAMES)
        player["volume_max"] = VOLUME_MAX
        last = getattr(getattr(self, "transitions", None), "last", None)
        if last:
            mix["last"] = dict(last)
        out = self._status_out(player, mix, temps, device)
        # Which modules are on, and which this node does not have (D179): the new panel leaves out what the node cannot
        # do, from the first answer, and follows a module switched on or off without asking GET /api/modules.
        out["modules"] = self.registry.brief()
        # Ask to join (D176): the requests that wait and how the recent ones ended, for an Owner's panel only, and never
        # through remote support. (An Owner over plain http while owner access is https-only never gets here: D79's gate.)
        if Auth.allows(device, "full") and not self.through_support(device, client):
            out["asks"] = self.asks.for_owners()
        return out

    def _status_out(self, player, mix, temps, device):
        return {"player": player, "mix": mix,
                # name: the node's own name, its host name's first label in lower case ("nxlx-node-01"), which the title bar shows
                "system": {"board": self.board["kind"], "model": self.board["model"], "name": socket.gethostname().split(".")[0].lower(),
                           "temp_c": max((t["celsius"] for t in temps), default=None)},
                "device": device, "support": self.support.banner(), "guest_controls": self.guests.state(),
                "reach": policy.reach(device, self.guests.locked()),
                "screen": self.screen.brief(),           # the mode in use, the one asked for, and why they differ (D90)
                "renderer": self.renderer.brief(),       # which program draws, the one chosen, and why they differ (D95)
                "presence": self.presence.view(device),  # who is connected and what changed last, as this device may be told (D126)
                "graphics_on": graphics_showing(self.settings),   # how many graphics (text, logos) are on the screen; for every role's header (D129)
                # the build of the panel's files the node serves now (mctl/webapp.py): an open panel that was served
                # another one loads itself again at a calm moment
                "build": self._panel_build()}

    def _panel_build(self):
        """The build of the panel's files (set by the server, which knows the folder), or None."""
        made = getattr(self, "panel_build", None)
        try:
            return made() if callable(made) else None
        except Exception:
            return None

    def access_on_screen(self):
        """True while the PIN or join codes are drawn on the display (on request, or the first-run screen)."""
        ps = self.pinscreen
        if ps is None:
            return False
        try:
            shown = getattr(ps, "controller_up", None)        # a code asked for from a MIDI controller (D61)
            stick = self.recovery.active() is not None if self.recovery is not None else False     # the PIN for a stick (D81)
            return bool(ps.status()["showing"]) or bool(shown and shown()) or stick or ps.auto_wanted()
        except Exception:
            return True                           # when unsure, treat it as shown: a snapshot then leaves the text out

    def preview_jpeg(self, device=None):
        """A JPEG of what the player is showing on the screen. One screenshot at a time; viewers who ask within
        PREVIEW_MIN_INTERVAL of the last one get the same frame, so ten phones cost no more than one. A failure
        (no picture yet) is remembered for a few seconds too, so requests cannot queue up behind a slow player.
        A player that runs and plays nothing answers 409 "nothing is on the screen right now", not an error.
        While the PIN or join codes are on the display, a device without full access gets the video only (no
        on-screen text or QR codes): otherwise a guest could read the full PIN or a presenter code off a snapshot.
        That is decided under the lock and looked at again after the picture is taken: a code drawn between the
        look and the screenshot (a hold on a controller can do that at any moment) would otherwise be in a picture
        served to a guest, and kept for the next ones. Such a picture is thrown away and taken again without text.
        A kept picture with text is given to a device without full access only if nothing secret was on the display
        both before and after it was taken."""
        full = Auth.allows(device, "full")
        with self._preview_lock:
            with_text = full or not self.access_on_screen()
            data = self._preview_take(with_text, full)
            if with_text and not full and not self._preview[3]:         # something secret appeared while it was taken
                self._preview = None
                data = self._preview_take(False, full)
            return data

    def _preview_take(self, with_text, full):
        """One picture (or the kept one). Call with `_preview_lock` held. What is kept: (when, the picture or the
        error, with text or not, and whether nothing secret was on the display before and after it was taken)."""
        if True:
            now = time.monotonic()
            cached = self._preview if self._preview and self._preview[2] == with_text else None
            if cached and with_text and not full and not (len(cached) > 3 and cached[3]):
                cached = None                     # taken while a PIN or code was up (for a full-access device): not for this one
            if cached and now - cached[0] < PREVIEW_MIN_INTERVAL:
                if isinstance(cached[1], ApiError):
                    raise ApiError(cached[1].status, cached[1].message)
                return cached[1]
            # mpv writes the picture, so it is in the player's own folder, where nobody else can leave a link.
            path = getattr(self.player, "preview_path", None) or os.path.join(self.player.rundir, paths.PREVIEW)
            ours = os.path.dirname(os.path.abspath(path)) == os.path.abspath(self.player.rundir)
            # nothing secret can be in it, as far as is known before (a device without full access is only here
            # with text when the caller has just looked)
            clean = not with_text or not full or not self.access_on_screen()
            try:
                before = None
                if ours:                          # one folder for everything (a desk, the tests): start clean
                    try:
                        os.unlink(path)
                    except FileNotFoundError:
                        pass
                else:
                    # On a box the picture is in the player's folder, which the panel must not touch and cannot:
                    # its sandbox mounts everything but its own folder read-only, so even trying to remove the
                    # file fails ("Read-only file system"). mpv writes over the old picture instead, and the
                    # panel tells a new one from the one that was there by what the file looks like now.
                    before = self._preview_mark(path)
                try:
                    self._player_call(self.player.screenshot, path, 60, with_text)
                except ApiError:
                    # An idle player has no picture to save and answers "error running command" (seen on a Pi 4).
                    # That is not a fault: say so in its own way, so the panel can say "nothing is on the screen".
                    if self._nothing_on_screen():
                        raise ApiError(409, "nothing is on the screen right now")
                    # An NDI source of which mpv cannot make a snapshot (a still source: seen on a Pi 4, where this
                    # was a 503 "mpv: error running command" while the picture was on the screen). Not "nothing on
                    # the screen" and not a player that is down: said as what it is.
                    if self._ndi_on_screen():
                        raise ApiError(409, NDI_NO_SNAPSHOT)
                    raise
                fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
                try:
                    st = os.fstat(fd)
                    if not stat.S_ISREG(st.st_mode):
                        raise ApiError(500, "preview file is not a regular file")
                    if before is not None and before == (st.st_ino, st.st_mtime_ns, st.st_ctime_ns):
                        raise ApiError(503, "the player did not produce a picture")     # the old one: never served again
                    with os.fdopen(fd, "rb", closefd=False) as f:
                        data = f.read(PREVIEW_MAX_BYTES + 1)
                finally:
                    os.close(fd)
                if not data.startswith(b"\xff\xd8") or len(data) > PREVIEW_MAX_BYTES:
                    raise ApiError(503, "the player did not produce a picture")
            except ApiError as e:
                self._preview = (time.monotonic(), e, with_text, True)
                raise
            except OSError as e:
                err = ApiError(503, "no picture to show: %s" % (e.strerror or e))
                self._preview = (time.monotonic(), err, with_text, True)
                raise err
            clean = clean and (not with_text or not self.access_on_screen())      # and none appeared while it was taken
            self._preview = (time.monotonic(), data, with_text, clean)
            return data

    def _ndi_said(self, status, device=None):
        """The last refusal of a pad's NDI source, for the pads (a controller's tap has no answer to carry it): kept
        until that source shows or the module goes off. Not for a Guest: the words can name a sender's address, and
        to him such a pad is "not available" (the review of 8cfde96)."""
        said = self._ndi_refused
        if policy.is_guest(device):
            return status
        if said and self.ndi is not None and self.registry.enabled("inputs-ndi") and status.get("ndi_id") != said["id"]:
            status["ndi_refused"] = dict(said)
        return status

    def _ndi_on_screen(self):
        """True when what the player reads is the NDI helper's pipe (asked only after a snapshot failed)."""
        if self.ndi is None or not self.ndi.current:
            return False
        try:
            return self.player.status().get("path") == self.ndi.fifo
        except Exception:
            return False

    def _nothing_on_screen(self):
        """True when the player runs and plays nothing (asked only after a snapshot failed)."""
        try:
            st = self.player.status()
        except Exception:
            return False
        return bool(st.get("running")) and not st.get("path")

    @staticmethod
    def _preview_mark(path):
        """What tells one written preview file from the next: which file it is and when it was last written or
        changed. Compared for "the same", never for "newer", so a clock that was set back does no harm. None if
        there is no file."""
        try:
            st = os.lstat(path)
        except OSError:
            return None
        return (st.st_ino, st.st_mtime_ns, st.st_ctime_ns)

    def _public_player_status(self):
        """Player status with stream passwords hidden and the saved stream's name added."""
        status = dict(self.player.status())
        path = status.get("path")
        # Set before any of the cases below hide the path (a shader, Vibes, a capture, NDI, the test pattern, a tone): the
        # panel's Play and Pause button reads these and never the path (review of PR 280)
        status["loaded"] = bool(status.get("running")) and isinstance(path, str) and bool(path)
        status["replay"] = self._last_play is not None
        # A live source that ended by itself (a stream that ran out, a sender that went, a player that was started
        # again) leaves no live source playing: the hold on the speed ends here, and the Mix speed is applied.
        if (self._speed_held and status.get("running") and not self._live_path(path)
                and time.monotonic() - self._speed_held_at >= self.SPEED_SETTLE):
            self._hold_speed(False)
            if not self._speed_held:
                status["speed"] = self.levels["speed"]
        if self.is_test_pattern(path):
            status["path"], status["test_pattern"] = None, True
            effect = self.effects.current()               # the colour bars are a picture too, and take an effect (seen on the Pi 4)
            if effect is not None:
                status["effect"] = effect["id"][:-3]
            return status
        if self.shaders.is_carrier(path):                 # a shader source: the blank picture under it is not a clip
            showing = self.shaders.on_screen()
            status["path"], status["shader"], status["vibes"] = None, (showing["id"][:-3] if showing else ""), self.vibes.running
            status["shader_preset"] = (showing.get("preset") if showing else None) or ""        # for the pad that started it (D73)
            # the preset the values came from, kept through changes, and whether they were changed since (D167)
            status["shader_from_preset"] = (showing.get("base", showing.get("preset")) if showing else None) or ""
            status["shader_changed"] = bool(showing.get("changed")) if showing else False
            effect = self.effects.current()               # an effect over the shader (D74)
            if effect is not None:
                status["effect"] = effect["id"][:-3]
            return status
        effect = self.effects.current()                   # an effect over the picture: its name, for the Live screen
        if effect is not None:
            status["effect"] = effect["id"][:-3]
        if self._speed_held:                              # a live source: it plays at 1, and the Mix speed waits
            status["speed_held"], status["speed_level"] = True, self.levels["speed"]
        if self.capture is not None and path == self.capture.fifo:
            cur = self.capture.status(devices=False)["current"] or {}
            status["path"], status["capture"] = None, cur or True
            return status
        if self.ndi is not None and path == self.ndi.fifo:
            status["path"], status["ndi"] = None, (self.ndi.current or {}).get("name") or True
            status["ndi_id"] = (self.ndi.current or {}).get("id") or ""      # for the pad that holds it
            if self._ndi_stuck():
                # mpv's path alone says "playing" for a load that never opened: nothing is on the screen. The
                # watch (ndi_tick) shows the source again once, and ends it with the reason if that does not help.
                status["ndi_opening"] = True
            return status
        for channel, url in getattr(self.player, "TEST_TONES", {}).items():
            if path == url:
                status["path"], status["test_tone"] = None, channel
                return status
        if isinstance(path, str) and "://" in path:
            for st in self.settings.data.get("streams", []):
                if st["url"] == path:
                    status["stream"] = st["name"]
            status["path"] = streams_mod.redact(path)
        return status

    def _statvfs_free(self, path=None):
        path = path or self.media_dir
        while path and not os.path.exists(path):  # a media folder not created yet: ask its parent
            parent = os.path.dirname(path)
            if parent == path:
                break
            path = parent
        try:
            st = os.statvfs(path)
        except OSError:
            return 0
        return st.f_bavail * st.f_frsize

    def _free_at(self, root):
        """Free bytes where `root` is (the folder this operation holds); a free-space function given to the Api for
        tests is asked as it is."""
        return self._statvfs_free(root) if self._free_space == self._statvfs_free else self._free_space()

    def sweep_stale_uploads(self, root=None):
        """Delete .upload-* temp files. They are hidden, can be gigabytes, and are left behind by a
        power cut or a killed service. Safe whenever no upload is running (we hold the lock or are starting)."""
        removed = 0
        root = root or self.media_dir
        places = [root]
        if self.is_drive_root(root):
            places += [p for p in (self._drive_folder(root, f) for f in mediadrive.FOLDERS) if p]
        for place in places:
            try:
                names = os.listdir(place)
            except OSError:
                continue
            for n in names:
                if n.startswith(".upload-"):
                    try:
                        os.unlink(os.path.join(place, n))
                        removed += 1
                    except OSError:
                        pass
        return removed

    def media(self, body, device, client):
        details, groups = [], None
        root, media_drive = self._media_now()
        if self.is_drive_root(root):
            groups = self._drive_groups(root)
            for g in groups:
                if g["id"] in mediadrive.PLAYABLE_FOLDERS:
                    details += [dict(f) for f in g["files"] if f["name"].lower().endswith(MEDIA_EXTENSIONS)]
        else:
            for name in self.media_list(root):
                try:
                    st = os.stat(os.path.join(root, name))
                    details.append({"name": name, "size": st.st_size, "modified": int(st.st_mtime)})
                except OSError:
                    pass
        if self.thumbs is not None and self.thumbs.enabled:     # D166: the key of each picture that is made, for its address
            made = {}
            for d in details:
                t = self.thumb_token(d["name"], root)
                if t:
                    d["thumb"] = made[d["name"]] = t
                elif self._thumb_gave_up(d["name"], root):
                    d["thumb_failed"] = True    # none comes soon: the panel stops looking for it
            for g in groups or ():
                for f in g["files"]:
                    if f["name"] in made:
                        f["thumb"] = made[f["name"]]
        out = {"files": [d["name"] for d in details], "details": details, "free": self._free_at(root),
               "max_upload": MAX_UPLOAD_BYTES, "usb": self.usb_drives(), "media_drive": media_drive,
               "autostart_usb": self.settings.data.get("autostart", {}).get("mode") == "usb",
               # what the Library takes, for its note before anything is chosen (D180)
               "limits": {"max_upload": MAX_UPLOAD_BYTES, "clips": list(VIDEO_EXTENSIONS),
                          "stills": list(IMAGE_EXTENSIONS), "sounds": list(AUDIO_EXTENSIONS)}}
        if groups is not None:          # a media drive is in: its folders are the library's groups (D152)
            out["groups"] = groups
        # the key before D152, for clients that still read it, with its own word for the state (it said no-clips)
        out["clip_stick"] = dict(media_drive, state="no-clips" if media_drive.get("state") == "no-media" else media_drive.get("state"))
        return out

    def _safe_new_name(self, name):
        if not valid_name(name):
            raise bad("invalid file name")
        if not name.lower().endswith(MEDIA_EXTENSIONS):
            raise bad("only video, image and audio files: " + ", ".join(MEDIA_EXTENSIONS))
        return name

    def _upload_folder(self, name, folder, layout):
        """The folder of the media drive a new file goes into, from the folder asked for or, without one, from its type.
        None without a drive. Raises 400 for a file the folder does not hold."""
        if not layout:
            if folder not in (None, ""):
                raise bad("this node has no media drive, so there are no folders")
            return None
        lower = name.lower()
        if folder in (None, ""):
            if lower.endswith(mediadrive.IMAGE_EXTENSIONS):
                return "stills"
            if lower.endswith(".svg"):
                return "logos"
            if lower.endswith(".fs"):
                return "shaders"
            if lower.endswith(mediadrive.VIDEO_EXTENSIONS + mediadrive.AUDIO_EXTENSIONS):
                return "loops"
            raise bad("not a file the media drive holds: video, sound, picture, SVG logo or .fs shader")
        if folder not in mediadrive.FOLDERS:
            raise bad("folder must be one of %s" % ", ".join(mediadrive.FOLDERS))
        if not lower.endswith(mediadrive.EXTENSIONS[folder]):
            raise bad("%s holds %s files" % (mediadrive.TITLES[folder], ", ".join(mediadrive.EXTENSIONS[folder])))
        return folder

    def upload(self, name, length, read, replace=False, check=None, clock=time.monotonic, folder=None, usb=False):
        """Store a file from a stream. `read(n)` returns up to n bytes (b'' at the end); `check()` is
        called between chunks and may raise ApiError to abandon the upload (device revoked). On a media drive the
        file goes into `folder` (loops, movies, stills, logos or shaders), or the one its type belongs in. `usb` is a
        copy from a USB drive: an uploaded shader's picture beside playback (D181) is for the panel's upload only."""
        where, media_drive = self._media_now()
        layout = self.is_drive_root(where)
        if not valid_name(name):
            raise bad("invalid file name")
        if layout:
            folder = self._upload_folder(name, folder, True)
        else:
            self._upload_folder(name, folder, False)
            name = self._safe_new_name(name)
        if not isinstance(length, int) or length <= 0:
            raise ApiError(411, "Content-Length required")
        if length > MAX_UPLOAD_BYTES:
            raise ApiError(413, "file is larger than the %d MB limit" % (MAX_UPLOAD_BYTES // (1024 * 1024)))
        if folder == "shaders" and length > self.shaders.max_source():
            raise ApiError(413, "a shader file is at most %d KB" % (self.shaders.max_source() // 1024))
        if media_drive["state"] in mediadrive.REFUSE_TEXT:      # a claimed stick that cannot take it: never onto the SD instead
            raise ApiError(409, mediadrive.REFUSE_TEXT[media_drive["state"]])
        root = os.path.realpath(where)
        try:
            os.makedirs(root, exist_ok=True)
        except OSError as e:
            raise ApiError(500, "media folder is not writable: %s" % (e.strerror or e))
        top = root
        if folder is not None:
            root = self._drive_folder(root, folder)
            if root is None:
                raise ApiError(409, "the %s folder of the media drive is missing; plug the drive in again" % folder)
        if not self._upload_lock.acquire(blocking=False):
            raise ApiError(409, "another upload is in progress")
        tmp = None
        try:
            self.sweep_stale_uploads(top)   # any .upload-* file now is left over from a crash: no upload is running
            if length + FREE_SPACE_RESERVE > self._free_at(root):
                raise ApiError(507, "not enough free space on the node")
            final = os.path.join(root, name)
            if os.path.lexists(final) and not replace:
                raise ApiError(409, "a file with that name already exists")
            if os.path.islink(final):
                raise ApiError(409, "refusing to replace a link")
            fd, tmp = tempfile.mkstemp(prefix=".upload-", dir=root)  # hidden, so it never shows in the list
            got, started = 0, clock()
            with os.fdopen(fd, "wb") as out:
                while got < length:
                    if check:
                        check()
                    chunk = read(min(CHUNK, length - got))
                    if not chunk:
                        break
                    out.write(chunk)
                    got += len(chunk)
                    elapsed = clock() - started
                    if elapsed > RATE_GRACE_SECONDS and got / elapsed < MIN_UPLOAD_RATE:
                        raise ApiError(408, "upload too slow (under %d KB/s); try again on a better connection"
                                       % (MIN_UPLOAD_RATE // 1024))
                out.flush()
                os.fsync(out.fileno())
            if got != length:
                raise ApiError(400, "upload was cut short (%d of %d bytes)" % (got, length))
            if folder == "shaders":         # the same checks as the shader import (D152): a bad one is refused and never stored
                with open(tmp, "rb") as f:
                    data = f.read(length)
                try:
                    self.shaders.check_upload(data)
                except ValueError as e:
                    raise ApiError(422, "%s: %s" % (name, e))
            try:
                os.chmod(tmp, 0o664)
            except OSError as e:
                if not mediadrive.is_unsupported(e):   # exFAT (the media drive) refuses modes: the mount's own mask applies
                    raise
            with self._media_lock:
                if replace:
                    os.replace(tmp, final)
                else:
                    try:
                        os.link(tmp, final)  # fails if the name appeared meanwhile: never overwrites silently
                    except FileExistsError:
                        raise ApiError(409, "a file with that name appeared during the upload")
                    except OSError as e:
                        if not mediadrive.is_unsupported(e):
                            raise
                        # exFAT has no hard links. Every write to the media folder holds this lock, so a name that is
                        # free now stays free until the rename.
                        if os.path.lexists(final):
                            raise ApiError(409, "a file with that name appeared during the upload")
                        os.rename(tmp, final)
                    else:
                        os.unlink(tmp)
                tmp = None
            self._fsync_dir(root)
            stored = folder + "/" + name if folder else name
        except (TimeoutError, ConnectionError):
            raise ApiError(400, "upload interrupted")
        except OSError as e:
            raise ApiError(500, "could not store the file: %s" % (e.strerror or e))
        finally:
            if tmp:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
            self._upload_lock.release()
        # The file is stored and named, and the lock is free: only now is it looked at (D180)
        return {"name": stored, "size": length, "uploaded": self._uploaded(stored, length, final, usb=usb)}

    @staticmethod
    def _upload_kind(name):
        lower = name.lower()
        for kind, ext in (("clip", VIDEO_EXTENSIONS), ("still", IMAGE_EXTENSIONS), ("sound", AUDIO_EXTENSIONS),
                          ("shader", (".fs",)), ("logo", (".svg",))):
            if lower.endswith(ext):
                return kind
        return "other"

    def _output_hz(self):
        """The output's real refresh rate, when the player has said it, else None."""
        from . import probe
        try:
            return probe.mode_hz(self.screen.brief().get("used"))
        except Exception:
            return None

    def _uploaded(self, name, size, path, usb=False):
        """What an upload's answer says of the file (D180): {name, size, kind} and, for a clip on a node that checks
        clips, {verdict, notes, info}. Never raises: the file is stored whatever the look finds."""
        out = {"name": name, "size": size, "kind": self._upload_kind(name)}
        if self.thumbs is not None and out["kind"] in ("clip", "still", "shader") and not os.path.islink(path):
            # its picture at the front of the queue (D166, D181): a clip's during playback, between transitions
            from .shaders import upload_thumb
            out.update(upload_thumb(self.thumbs, os.path.realpath(path), beside=not usb))
        if out["kind"] != "clip" or self.clipcheck is None:
            return out
        try:
            out.update(self.clipcheck.check(path, self.board.get("kind"), self._output_hz()))
        except Exception as e:
            print("nxlx-web: the clip check failed: %s" % e)
            out.update(verdict="pending", notes=[])
        return out

    # --- logos and other pictures (D129): received here, decoded only by nxlx-raster ---------------------------------
    def graphics_upload(self, name, length, read, replace=False, check=None, clock=time.monotonic):
        """Receive a PNG, JPEG or SVG from a stream and store it as a clean PNG. Nothing is decoded in this process:
        mctl/raster.py checks the type, the size and the header's dimensions, then asks nxlx-raster. `read(n)` returns up
        to n bytes (b'' at the end); `check()` may raise ApiError to abandon the upload (device revoked)."""
        raster = self.raster
        try:
            self.graphics.stored_name(name)       # a name that cannot be stored is refused before a byte is read
        except raster.RasterError as e:
            raise ApiError(e.status, e.message)
        if not isinstance(length, int) or length <= 0:
            raise ApiError(411, "Content-Length required")
        if length > raster.MAX_PICTURE_BYTES:
            raise ApiError(413, "A picture may be at most %d MB." % (raster.MAX_PICTURE_BYTES // (1024 * 1024)))
        if not self._upload_lock.acquire(blocking=False):
            raise ApiError(409, "another upload is in progress")
        try:
            if length + FREE_SPACE_RESERVE > self._free_space():
                raise ApiError(507, "not enough free space on the node")
            data, started = bytearray(), clock()
            while len(data) < length:
                if check:
                    check()
                chunk = read(min(CHUNK, length - len(data)))
                if not chunk:
                    break
                data += chunk
                if len(data) >= min(length, 512) and length > raster.MAX_SVG_BYTES and raster.sniff(bytes(data[:512])) == "svg":
                    raise ApiError(413, "An SVG file may be at most 1 MB.")       # told before the rest is read
                elapsed = clock() - started
                if elapsed > RATE_GRACE_SECONDS and len(data) / elapsed < MIN_UPLOAD_RATE:
                    raise ApiError(408, "upload too slow (under %d KB/s); try again on a better connection" % (MIN_UPLOAD_RATE // 1024))
            if len(data) != length:
                raise ApiError(400, "upload was cut short (%d of %d bytes)" % (len(data), length))
            try:
                return self.graphics.store(name, bytes(data), replace=replace)
            except raster.RasterError as e:
                raise ApiError(e.status, e.message)
        except (TimeoutError, ConnectionError):
            raise ApiError(400, "upload interrupted")
        finally:
            self._upload_lock.release()

    def graphics_files(self, body, device, client):
        return self.graphics.state()

    # --- text and logos on the screen (D129, slice 2): Operator and up; a Guest never reaches any of it ----------------
    def get_graphics(self, body, device, client):
        """GET /api/graphics: the stage, every graphic with its status, the limits, what this node can do, the fonts and
        the files of the graphics store."""
        return self.gfx.state()

    def set_graphics(self, body, device, client):
        """POST /api/graphics: add, change, show, hide, move and remove graphics, and Hide all (design 8.2). A text the
        person typed is cleaned and never interpreted (mctl/graphics.py)."""
        from . import graphics as graphics_mod
        if isinstance(device, dict) and device.get("id") in CONTROLLERS and "text" in body and not self.gfx.controllers_may_push():
            raise ApiError(403, "controllers may not push text (the switch on the OSC page is off)")
        try:
            return self.gfx.change(body)
        except graphics_mod.GraphicsError as e:
            raise ApiError(e.status, e.message)

    def graphics_controllers(self, body, device, client):
        """{"allow": true | false}: the owner's switch "Controllers may push text" (full access). Off unless switched on."""
        from . import graphics as graphics_mod
        if set(body) != {"allow"}:
            raise bad("send allow: true or false")
        try:
            return self.gfx.set_controllers(body["allow"])
        except graphics_mod.GraphicsError as e:
            raise ApiError(e.status, e.message)

    def graphics_fonts(self, body, device, client):
        from . import graphics as graphics_mod
        return {"fonts": [dict(f) for f in graphics_mod.FONTS]}

    def graphics_preview(self, ident, text=None):
        """GET /api/graphics/preview.png?id=[&text=]: the node-made picture of one graphic, rate limited (5 a second).
        `text` is a line as typed and not yet sent: it is drawn in the preview and kept nowhere."""
        from . import graphics as graphics_mod
        try:
            return self.gfx.preview(ident, text)
        except graphics_mod.GraphicsError as e:
            raise ApiError(e.status, e.message)

    def graphics_file_change(self, body, device, client):
        """POST /api/graphics/file: {"delete": "name.png"} or {"rename": "name.png", "new": "other.png"}."""
        try:
            if isinstance(body.get("import"), str) and set(body) <= {"import", "replace"}:
                return self.logo_to_graphics(body["import"], body.get("replace", False))
            if isinstance(body.get("delete"), str) and "rename" not in body:
                return self.graphics.delete(body["delete"])
            if isinstance(body.get("rename"), str) and "delete" not in body:
                return self.graphics.rename(body["rename"], body.get("new"))
        except self.raster.RasterError as e:
            raise ApiError(e.status, e.message)
        raise bad("send {delete: name}, {rename: name, new: name} or {import: logos/name.png}")

    def logo_to_graphics(self, ref, replace=False):
        """A PNG or SVG from the media drive's logos folder into the graphics store, so it can be laid over the picture
        (D152). It goes through the same pipeline as an upload: the type is taken from the bytes, the helper makes a new
        PNG from the pixels (transparency kept), nothing else of the file survives."""
        if not isinstance(replace, bool):
            raise bad("replace must be true or false")
        parts = split_ref(ref)
        if parts is None or parts[0] != "logos" or not parts[1].lower().endswith(mediadrive.EXTENSIONS["logos"]):
            raise bad("choose a PNG or SVG from the logos folder of the media drive")
        folder = self.drive_folder("logos")
        if folder is None:
            raise ApiError(404, "no media drive is in")
        path = os.path.join(folder, parts[1])
        if os.path.islink(path) or not os.path.isfile(path):
            raise ApiError(404, "file not found")
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            with os.fdopen(fd, "rb") as f:
                if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                    raise ApiError(404, "file not found")
                data = f.read(self.raster.MAX_PICTURE_BYTES + 1)
        except OSError as e:
            raise ApiError(404, "cannot read that file: %s" % (e.strerror or e))
        if len(data) > self.raster.MAX_PICTURE_BYTES:
            raise ApiError(413, "A picture may be at most %d MB." % (self.raster.MAX_PICTURE_BYTES // (1024 * 1024)))
        if not self._upload_lock.acquire(blocking=False):
            raise ApiError(409, "another upload is in progress")
        try:
            return self.graphics.store(parts[1], data, replace=replace)
        finally:
            self._upload_lock.release()

    def thumb_token(self, name, root=None):
        """The key of the thumbnail of the clip or still `name` (D166) when it is made, else None (and it is asked for)."""
        if self.thumbs is None or not self.thumbs.enabled or not self._thumb_kind(name):
            return None
        try:
            return self.thumbs.token(os.path.realpath(self.resolve_media(name, os.path.realpath(root) if root else None)))
        except ApiError:
            return None

    def _thumb_gave_up(self, name, root=None):
        if not self._thumb_kind(name):
            return False
        try:
            return self.thumbs.gave_up(os.path.realpath(self.resolve_media(name, os.path.realpath(root) if root else None)))
        except ApiError:
            return False

    @staticmethod
    def _thumb_kind(name):
        return isinstance(name, str) and name.lower().endswith(VIDEO_EXTENSIONS + IMAGE_EXTENSIONS)

    def media_thumb(self, name):
        """(jpeg bytes, key) of the thumbnail of a clip or a still of the media library (GET /api/media/thumb, D166).
        The name is resolved as a play is (resolve_media): only a file of the media folder, never a path outside it."""
        if self.thumbs is None or not self.thumbs.enabled:
            raise ApiError(404, "this node makes no thumbnails")
        if not self._thumb_kind(name):
            raise bad("only clips and stills have thumbnails")
        path = os.path.realpath(self.resolve_media(name))
        got = self.thumbs.read(path)
        if got is None:
            raise ApiError(404, "no thumbnail yet")
        return got

    def shader_thumb_token(self, sid):
        """The key of the picture of the shader `sid` (D181) when it is made, else None (and it is asked for). None
        on a node whose shaders are off or not there, or that draws no shader pictures."""
        shaders = getattr(self, "shaders", None)
        if self.thumbs is None or not self.thumbs.shaders or shaders is None or not shaders.enabled():
            return None
        try:
            return self.thumbs.token(os.path.realpath(shaders._path(sid)[0]))
        except ApiError:
            return None

    def shader_thumb(self, sid):
        """(jpeg bytes, key) of the picture of a shader of the library (GET /api/shaders/thumb, D181). The id is
        found as a play finds it (Engine._path): a file of the shader folders only, never a path."""
        shaders = getattr(self, "shaders", None)
        if self.thumbs is None or not self.thumbs.shaders or shaders is None or not shaders.enabled():
            raise ApiError(404, "this node makes no shader thumbnails")
        path = os.path.realpath(shaders._path(sid)[0])
        got = self.thumbs.read(path)
        if got is None:
            raise ApiError(404, "no thumbnail yet")
        return got

    def _thumb_forget(self, path):
        if self.thumbs is not None:
            self.thumbs.forget(os.path.realpath(path))

    def graphics_thumb(self, name):
        try:
            return self.graphics.thumbnail(name)
        except self.raster.RasterError as e:
            raise ApiError(e.status, e.message)

    # --- copy a clip from a USB drive into the media folder (the old "Loading from USB to internal") ---------
    def import_usb(self, body, device, client):
        """{"usb": "LABEL/name.mp4", "replace": bool}: copy it into the media folder in the background, with the
        same checks as an upload (name, free space, a hidden temporary file, never overwriting unless asked).
        One copy or upload at a time. GET /api/media/import shows the progress."""
        src = self.resolve_usb(body.get("usb"))
        replace = body.get("replace", False)
        if not isinstance(replace, bool):
            raise bad("replace must be true or false")
        name = os.path.basename(src)
        try:
            fd = os.open(src, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except OSError as e:
            raise ApiError(404, "cannot read that file: %s" % (e.strerror or e))
        try:
            f = os.fdopen(fd, "rb")
        except OSError:
            os.close(fd)
            raise ApiError(404, "cannot read that file")
        try:
            size = os.fstat(f.fileno()).st_size
        except OSError:
            f.close()
            raise ApiError(404, "cannot read that file")
        if size == 0:
            f.close()
            raise bad("that file is empty")
        with self._import_lock:
            if self._care_busy == "a factory reset":      # it may be deleting the clips right now
                f.close()
                raise ApiError(409, "a factory reset is running")
            if self._import.get("active"):
                f.close()
                raise ApiError(409, "a copy is already running")
            self._import = {"active": True, "name": name, "from": body["usb"], "size": size, "done": 0, "cancel": False}
        job = self._import

        def read(n):
            try:
                chunk = f.read(n)
            except OSError:
                raise ApiError(503, "the USB drive stopped answering (pulled out, or damaged)")
            job["done"] += len(chunk)
            return chunk

        token_device = device.get("id") if device else None

        def check():
            if job["cancel"]:
                raise ApiError(499, "copy cancelled")
            if token_device and not any(d["id"] == token_device for d in self.auth.list_devices()) and not device.get("remote"):
                raise ApiError(403, "the device that started the copy was removed")

        def run():
            try:
                result = self.upload(name, size, read, replace=replace, check=check, usb=True)
                job.update(active=False, result=result)
            except ApiError as e:
                job.update(active=False, error=e.message)
            except Exception as e:           # something unexpected: logged, said plainly
                print("nxlx-web: USB copy failed: %s" % e)
                job.update(active=False, error="the copy failed")
            finally:
                f.close()
        threading.Thread(target=run, name="usb-import", daemon=True).start()
        return self.import_status({}, device, client)

    def import_status(self, body, device, client):
        j = self._import
        return {k: j.get(k) for k in ("active", "name", "from", "size", "done", "error", "result") if k in j} or {"active": False}

    def import_cancel(self, body, device, client):
        if self._import.get("active"):
            self._import["cancel"] = True
        return self.import_status(body, device, client)

    @staticmethod
    def _fsync_dir(path):
        try:
            fd = os.open(path, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        except OSError:
            pass  # not every filesystem supports it (some USB mounts); the file itself was synced

    def _real_media_file(self, name, root=None):
        """The path of a real (non-link) media file called `name` in `root` (the folder the caller resolved once);
        links are refused so a delete or rename can never act on something other than the name the user saw."""
        root = root or os.path.realpath(self.media_dir)
        ref = split_ref(name)
        if ref is not None and ref[0] is not None:
            # a file of the media drive's folders (D152): any type that folder holds (an SVG logo, a shader)
            folder, base = ref
            if not base.lower().endswith(mediadrive.EXTENSIONS[folder]):
                raise bad("not a file of the %s folder" % folder)
            where = self._drive_folder(root, folder)
            plain = os.path.join(where, base) if where else None
            if plain is None or not os.path.lexists(plain):
                raise ApiError(404, "file not found")
            if os.path.islink(plain):
                raise ApiError(409, "%s is a link; change it on the node, not from here" % name)
            if not os.path.isfile(plain):
                raise ApiError(404, "file not found")
            return plain
        found = self.resolve_media(name, root)
        plain = os.path.join(root, name)
        if ref is not None and ref[0] is None and self.is_drive_root(root):      # a plain name on a drive: where it was found
            plain = os.path.join(os.path.dirname(found), name)
        if os.path.islink(plain):
            raise ApiError(409, "%s is a link; change it on the node, not from here" % name)
        return plain

    def _pads_using(self, name, path=None, root=None):
        """The pads (bank, index) that hold the file `name`: by the same spelling, and, with the real `path` of the file
        (a media drive), by any other spelling of it ("a.mp4" and "loops/a.mp4" are one file)."""
        hits = []
        for b, bank in enumerate(self.settings.data["pads"]["banks"]):
            for i, p in enumerate(bank["pads"]):
                f = p.get("file")
                if not f:
                    continue
                if f == name:
                    hits.append((b, i))
                elif path is not None:
                    try:
                        if self.resolve_media(f, root) == path:
                            hits.append((b, i))
                    except ApiError:
                        pass
        return hits

    def delete_media(self, body, device, client):
        name = body.get("name")
        with self._media_lock:
            root = os.path.realpath(self._media_now()[0])
            path = self._real_media_file(name, root)
            using = self._pads_using(name, os.path.realpath(path), root)       # counted before the file is gone
            real = os.path.realpath(path)
            try:
                os.unlink(path)
            except OSError as e:
                raise ApiError(500, "could not delete: %s" % (e.strerror or e))
            self._thumb_forget(real)            # its thumbnail goes with it (D166)
        return {"deleted": name, "pads_using": len(using)}

    def rename_media(self, body, device, client):
        name = body.get("name")
        folder = (split_ref(name) or (None, None))[0]
        new = body.get("new")
        if folder is not None:               # on a media drive a file stays in its folder; the new name may be given with it
            if isinstance(new, str) and new.startswith(folder + "/"):
                new = new[len(folder) + 1:]
            if not valid_name(new):
                raise bad("invalid file name")
            if not new.lower().endswith(mediadrive.EXTENSIONS[folder]):
                raise bad("%s holds %s files" % (mediadrive.TITLES[folder], ", ".join(mediadrive.EXTENSIONS[folder])))
        else:
            new = self._safe_new_name(new)
        with self._media_lock:
            root = os.path.realpath(self._media_now()[0])
            src = self._real_media_file(name, root)
            using = self._pads_using(name, os.path.realpath(src), root)         # by every spelling of the file
            dst = os.path.join(os.path.dirname(src), new)
            try:
                os.link(src, dst)  # fails if `new` exists: a rename must never overwrite
            except FileExistsError:
                raise ApiError(409, "a file with that name already exists")
            except OSError as e:
                if not mediadrive.is_unsupported(e):
                    raise ApiError(500, "could not rename: %s" % (e.strerror or e))
                if os.path.lexists(dst):          # exFAT, no hard links: the lock keeps the name free until the rename
                    raise ApiError(409, "a file with that name already exists")
                try:
                    os.rename(src, dst)
                except OSError as e2:
                    raise ApiError(500, "could not rename: %s" % (e2.strerror or e2))
            else:
                os.unlink(src)
            self._fsync_dir(os.path.dirname(dst))
            self._thumb_forget(src)             # the new name gets a thumbnail of its own (D166)
        answer = folder + "/" + new if folder is not None else new
        with self.settings.lock:  # pads that used the old name follow the file, each in its own spelling
            for b, i in using:
                pad = self.settings.data["pads"]["banks"][b]["pads"][i]
                pad["file"] = pad["file"].partition("/")[0] + "/" + new if "/" in pad["file"] else new
            self.settings.save()
        return {"name": answer}

    def get_pads(self, body, device, client):
        return self._pads_answer(device)

    def _pads_answer(self, device):
        """The banks, and for anyone above a Guest the names of the NDI sources that pads hold: {"ndi": {id: {"name",
        "from"}}}. A pad stores the id alone (D62); a Guest, who has no NDI page, gets no such list and no addresses
        (he sees a pad's label like anyone, and the editor fills it with the source's name)."""
        out = {"banks": self.settings.data["pads"]["banks"]}
        if self.thumbs is not None and self.thumbs.enabled:
            # D166: {file: key} for each clip or still of a pad whose thumbnail is made (a Guest sees them too: the
            # pads show them). The rest are asked for, and come in a later answer.
            thumbs, root = {}, os.path.realpath(self._media_now()[0])
            for b in out["banks"]:
                for p in b.get("pads", []):
                    f = p.get("file") if isinstance(p, dict) else None
                    if f and f not in thumbs:
                        thumbs[f] = self.thumb_token(f, root)
            out["thumbs"] = {f: t for f, t in thumbs.items() if t}
            # D181: {shader id: key} for each shader pad whose picture is made (none where shaders are off or absent)
            pics = {}
            for b in out["banks"]:
                for p in b.get("pads", []):
                    sid = (self.pad_shader(p) or (None,))[0]
                    if isinstance(sid, str) and sid and sid not in pics:
                        pics[sid] = self.shader_thumb_token(sid)
            if any(pics.values()):
                out["shader_thumbs"] = {s: t for s, t in pics.items() if t}
        if not policy.is_guest(device):
            from . import ndi as ndi_mod
            held = {self.pad_ndi(p) for b in out["banks"] for p in b["pads"]} - {None}
            if held:
                out["ndi"] = {r["id"]: {"name": r["name"], "from": r["from"]}
                              for r in ndi_mod.saved_sources(self.settings.data.get("ndi")) if r["id"] in held}
            cued = {(self.pad_render(p) or {}).get("node") for b in out["banks"] for p in b["pads"]} - {None}
            if cued:                   # the names of the render nodes that pads cue (D94); never a host or a port here
                out["render"] = {n["id"]: {"name": n["name"]} for n in self._render_nodes() if n["id"] in cued}
        return out

    @staticmethod
    def pad_ndi(pad):
        """The id of the NDI source a pad holds, else None (D62, 2026-10-11). Such a pad keeps `file` empty and has
        the id under `ndi` and nothing else of the source: no name, no address. A pad with a clip is a clip pad and
        one with a shader is a shader pad, whatever else a hand-edited file put beside them."""
        if not isinstance(pad, dict) or pad.get("file") or Api.pad_shader(pad):
            return None
        sid = pad.get("ndi")
        return sid if isinstance(sid, str) and re.fullmatch(r"[0-9a-f]{12}", sid) else None

    def _ndi_allowed(self, sid):
        """The allowed source with this id, {"id", "name", "from"}, or None."""
        from . import ndi as ndi_mod
        for row in ndi_mod.saved_sources(self.settings.data.get("ndi")):
            if row["id"] == sid:
                return row
        return None

    def _ndi_bound(self, row):
        """True when the Owner gave this source's machine as an address to ask (NDI input, "Addresses to ask")."""
        from . import ndi as ndi_mod
        return ndi_mod.host_of(row["from"]) in ndi_mod.saved_addresses(self.settings.data.get("ndi"))[0]

    @staticmethod
    def pad_shader(pad):
        """(shader id, preset name or None) of a pad that holds a generator shader, else None (D73). Such a pad keeps
        `file` empty and names the shader under `shader`, with `preset` beside it if one was chosen: no new schema,
        and a release that does not know the keys sees an empty pad. A pad with a clip is a clip pad whatever else
        it carries."""
        if not isinstance(pad, dict) or pad.get("file"):
            return None
        sid = pad.get("shader")
        if not isinstance(sid, str) or not sid:
            return None
        preset = pad.get("preset")
        return sid, (preset if isinstance(preset, str) and preset else None)

    @staticmethod
    def pad_render(pad):
        """The render cue a pad holds (D94), checked, else None. Such a pad keeps `file` empty and has the cue under
        `render` ({"node", "address", "args", "show"}); a release that does not know the key sees an empty pad. A
        clip, a shader or an NDI source beside it in a hand-edited file wins, in that order."""
        if not isinstance(pad, dict) or pad.get("file") or Api.pad_shader(pad) or Api.pad_ndi(pad):
            return None
        from . import render as render_mod
        try:
            return render_mod.cue_form(pad.get("render")) if pad.get("render") is not None else None
        except render_mod.RenderError:
            return None

    def _shader_preset(self, sid, preset):
        """The preset of `sid` that is called `preset`, by its stored name, or 404."""
        from . import shaderlive
        if isinstance(preset, str) and shaderlive.name_ok(preset):
            want = shaderlive.name_key(preset)
            for row in self.shaders.config().get("presets", {}).get(sid, []):
                if shaderlive.name_key(row["name"]) == want:
                    return row["name"]
        raise ApiError(404, "%s has no preset of that name" % sid)

    def set_pad(self, body, device, client):
        """{"bank", "index", "label"?, "file"?, "ending"?} for a clip, or {"bank", "index", "label"?, "shader",
        "preset"?} for a generator shader (D73). A shader pad stores no ending: a shader has no end."""
        bank = number(body, "bank", 0, len(self.settings.data["pads"]["banks"]) - 1, integer=True)
        # (every pad the bank has: 16 since D156, settings.fit_pads)
        index = number(body, "index", 0, len(self.settings.data["pads"]["banks"][bank]["pads"]) - 1, integer=True)
        label, file = body.get("label", ""), body.get("file", "")
        if not isinstance(label, str) or len(label) > 40 or re.search(r"[\x00-\x1f]", label):
            raise bad("invalid label")
        ending = body.get("ending", "loop")
        if ending not in ("loop", "stop", "hold"):
            raise bad("a pad ends with loop, stop or hold")
        if file != "":
            if not valid_ref(file) or not file.lower().endswith(MEDIA_EXTENSIONS):
                raise bad("invalid file name")
        pad = {"label": label, "file": file, "ending": ending}
        shader = body.get("shader", "")
        if shader != "":
            if file != "":
                raise bad("a pad holds a clip or a shader, not both")
            if body.get("ndi", "") != "":
                raise bad("a pad holds a clip, a shader or an NDI source, not two of them")
            path, _ = self.shaders._path(shader)            # 400 for a name that is none, 404 for one that is not here
            try:
                self.shaders._parsed(path)
            except ValueError as e:
                raise ApiError(422, "%s cannot be shown: %s" % (shader, e))
            pad = {"label": label, "file": "", "shader": shader}
            if body.get("preset") not in (None, ""):
                pad["preset"] = self._shader_preset(shader, body["preset"])
        elif body.get("preset") not in (None, ""):
            raise bad("a preset belongs to a shader: name the shader too")
        source = body.get("ndi", "")
        allow = None
        if source != "":
            # An NDI source (D62, 2026-10-11): by the id of a source that is allowed already, or of one the helper
            # lists NOW, which this makes allowed. Never a name or an address typed into the pad.
            from . import ndi as ndi_mod
            if file != "" or shader != "":
                raise bad("a pad holds a clip, a shader or an NDI source, not two of them")
            if not isinstance(source, str) or not ndi_mod._ID.fullmatch(source):
                raise bad("an NDI source is chosen from the list, by its id")
            self._need_ndi()
            if self._ndi_allowed(source) is None:
                rows, why = self.ndi.find()             # outside the settings' lock: it asks the helper
                seen = [r for r in rows if r["id"] == source]
                if not seen:
                    raise ApiError(404, why or "that NDI source is not on the network now: a pad takes a source that is on the list")
                if seen[0].get("twins"):
                    raise ApiError(409, "two senders announce '%s' from %s: a pad cannot hold a source the node cannot tell apart"
                                   % (seen[0]["name"], ndi_mod.host_of(seen[0]["from"])))
                allow = {"id": source, "name": seen[0]["name"], "from": seen[0]["from"]}
            pad = {"label": label, "file": "", "ndi": source}
        if body.get("render") is not None:
            # A render cue (D94): an OSC message to a node the Owner listed, and whether to show its picture. The
            # node must be in the list now; where the cue may really go is decided again when it is sent.
            from . import render as render_mod
            if file != "" or shader != "" or source != "":
                raise bad("a pad holds a clip, a shader, an NDI source or a render cue, not two of them")
            try:
                cue = render_mod.cue_form(body["render"])
            except render_mod.RenderError as e:
                raise bad(str(e))
            node = self._render_node(cue["node"])
            if cue["show"] and not node["ndi"]:
                raise ApiError(409, "%s has no NDI picture chosen: the owner chooses one under Render nodes, or the cue only sends" % node["name"])
            pad = {"label": label, "file": "", "render": cue}
        with self.settings.lock:
            if allow is not None and self._ndi_allowed(source) is None:
                rows = ndi_mod.saved_sources(self.settings.data.get("ndi"))
                if len(rows) >= ndi_mod.MAX_ALLOWED:
                    raise bad("at most %d NDI sources can be kept for pads; the owner removes one under NDI input" % ndi_mod.MAX_ALLOWED)
                self._ndi_write(sources=rows + [allow])
                self.log("nxlx-web: NDI source '%s' from %s is allowed for pads, by device %s (from %s)"
                         % (allow["name"], allow["from"], (device or {}).get("id"), client))
            self.settings.data["pads"]["banks"][bank]["pads"][index] = pad
            self.settings.save()
        if allow is not None and self.ndi is not None:      # the helper keeps an allowed source in its list while it is there
            self.ndi._wanted()
            self.ndi.sync()
        return self._pads_answer(device)

    def pads_follow_preset(self, sid, was, to):
        """A preset of `sid` was renamed: the pads that start the shader with it follow, as a clip's pads follow the
        clip's new name. The caller holds the settings' lock and saves (LiveEngine.preset_rename: one write for the
        preset's new name and the pads)."""
        from . import shaderlive
        for bank in self.settings.data["pads"]["banks"]:
            for pad in bank["pads"]:
                held = self.pad_shader(pad)
                if held and held[0] == sid and held[1] is not None and shaderlive.name_key(held[1]) == shaderlive.name_key(was):
                    pad["preset"] = to

    def _play_shader_pad(self, held, device):
        """A pad that holds a generator shader (D73): the shader is shown exactly as choosing it by hand on the
        Shaders screen shows it, through the one path a generator has (LiveEngine.play, which ends the rotation,
        takes the screen under the player's lock as the newest wish and sets the level by the level's rule). It is
        called before this play has claimed anything: the engine's lock stands before the player's (mctl/locks.py),
        and a ticket taken here would be a second newest wish.

        From the panel, the autostart and anything else that waits for its answer, the answer says whether the GPU
        took the shader. A controller (MIDI, OSC, DMX, a Room scene) must not wait while the GPU looks at a shader
        it has not seen: its tap is queued for the engine's worker, as its own shader actions are (apply_preset),
        and a refusal is kept where the Shaders screen shows it. What can be said at once is said at once either
        way: the module off, the shader gone, the preset gone."""
        sid, preset = held
        engine = self.shaders
        engine._need()
        try:
            path, _ = engine._path(sid)
        except ApiError as e:
            if e.status != 404:
                raise
            raise ApiError(404, "this pad's shader, %s, is not on the node any more (deleted or renamed): choose another for the pad" % sid)
        said = {}
        if preset is not None:
            try:
                preset = self._shader_preset(sid, preset)
            except ApiError:
                # The pad's preset was deleted (a rename carries the pads): the shader is there, so it is shown
                # with its own start, as Vibes does for a set that names a preset that is gone, and the answer and
                # the journal say so. (It used to refuse the tap.)
                said["note"] = "this pad's preset, %s, is gone: the shader starts as it does by itself. Choose a preset for the pad again" % preset
                log = getattr(self, "log", None)
                if log is not None:
                    log("nxlx-web: a pad's preset of %s is gone (%s); shown with the shader's own start" % (sid, preset))
                preset = None
        try:
            engine._parsed(path)                    # before Vibes is ended: a file that no longer reads shows nothing
        except ValueError as e:
            raise ApiError(422, "this pad's shader, %s, cannot be shown: %s" % (sid, e))
        if isinstance(device, dict) and device.get("id") in CONTROLLERS:
            self.vibes.yield_screen()               # now, at the tap: the worker never ends a rotation
            engine.queue_show(sid, preset)          # with the epoch and the level's mark of this moment
            return dict({"playing": sid, "shader": sid, "pending": True}, **said)
        engine.play(sid, None, None, preset)
        return dict({"playing": sid, "shader": sid}, **said)

    @staticmethod
    def _ending(body, default):
        """What happens at the end: body["ending"] (loop, stop, next, hold), else the legacy body["loop"], else `default`."""
        if "ending" in body:
            if body["ending"] not in ENDINGS:
                raise bad("ending must be one of " + ", ".join(ENDINGS))
            return body["ending"]
        if "loop" in body:
            if not isinstance(body["loop"], bool):
                raise bad("loop must be true or false")
            return "loop" if body["loop"] else "stop"
        return default

    @staticmethod
    def _shuffle_flag(body):
        v = body.get("shuffle", False)
        if not isinstance(v, bool):
            raise bad("shuffle must be true or false")
        return v

    def _start_list(self, paths, ending, shuffle, image_seconds=None):
        if shuffle:
            import random
            paths = list(paths)
            random.SystemRandom().shuffle(paths)
        mark = self._level_mark()
        black = self._black_start()         # a list onto an empty screen comes up from black with a timed transition (D173)
        dark = self._darken(mark) if black is not None else None
        try:
            self._as_newest("another play", self.player.play, paths, ending == "loop", None, False, self.spawn, ending, image_seconds)
        except BaseException:
            if dark is not None:
                self._level_back(dark)
            raise
        self._show_level(dark if dark is not None else mark, black=black if dark is not None else None)
        self._started_playing()
        return paths

    def play_usb_drive(self, body):
        """{"usb_drive": label, "shuffle": bool}: every clip at the top of that USB drive, looping. Used by autostart,
        so the drive that was plugged in is the one that plays (not whichever the /media/usb link points to)."""
        label = body.get("usb_drive")
        shuffle = body.get("shuffle", False)
        if not isinstance(shuffle, bool):
            raise bad("shuffle must be true or false")
        drive = [d for d in self.usb_drives() if d["drive"] == label]
        if not drive:
            raise ApiError(404, "no USB drive called %s" % label)
        paths = []
        for f in drive[0]["files"]:
            try:
                paths.append(self.resolve_usb("%s/%s" % (label, f["name"])))
            except ApiError:
                pass
        if not paths:
            raise ApiError(404, "no clips at the top of %s" % label)
        self._start_list(paths, "loop", shuffle)
        return {"playing": label, "files": len(paths)}

    def play_slideshow(self, body):
        """The images of the media folder, or of a USB drive, one after another: {"slideshow": {"source": "media" or a
        drive label, "seconds": 0.1 to 3600, "ending": ..., "shuffle": ...}}. The old Presenter tab's Slide Show."""
        spec = body.get("slideshow")
        if not isinstance(spec, dict):
            raise bad("slideshow must be an object")
        seconds = number(spec, "seconds", SLIDE_MIN, SLIDE_MAX)
        ending = self._ending(spec, "loop")
        shuffle = self._shuffle_flag(spec)
        source = spec.get("source", "media")
        if source == "media":
            root = os.path.realpath(self.media_dir)
            if self.is_drive_root(root):          # a media drive: the pictures are in its stills folder (D152)
                root = self._drive_folder(root, "stills")
                if root is None:
                    raise ApiError(404, "no images there")
        else:
            if not isinstance(source, str) or not _usb_label_ok(source):
                raise bad("unknown source")
            root = os.path.join(os.path.realpath(self.usb_root), source)
            if os.path.islink(root) or os.path.realpath(root) != root or not os.path.isdir(root):
                raise ApiError(404, "that USB drive is not mounted")
        names = []
        try:
            with os.scandir(root) as it:
                for _, e in zip(range(USB_SCAN_LIMIT), it):
                    if (not e.name.startswith(".") and e.name.lower().endswith(IMAGE_EXTENSIONS) and valid_name(e.name)
                            and not e.is_symlink() and e.is_file()):
                        names.append(e.name)
        except OSError:
            raise ApiError(404, "cannot read that folder")
        if not names:
            raise ApiError(404, "no images there")
        names.sort(key=str.lower)
        paths = [os.path.join(root, n) for n in names[:PRESET_MAX_FILES]]
        self._start_list(paths, ending, shuffle, seconds)
        return {"playing": "slideshow", "images": len(paths), "seconds": seconds}

    def play_preset(self, body, name):
        """A legacy start script name (startlessonce05 ...) played from the media folder or, for the usb ones, the USB drive."""
        try:
            preset = presets.parse_legacy_name(name if isinstance(name, str) else "")
            where = self.media_dir
            if self.is_drive_root(where):          # a media drive: the clips are in its loops folder (D152)
                where = self._drive_folder(where, "loops") or where
            files = presets.resolve_files(preset, where, self.usb_link)
        except PlayerError as e:
            raise bad(str(e))
        if preset["usb"]:
            root = os.path.realpath(self.usb_link)
            # /media/usb is either a link to a mounted drive folder or (old images) a real folder the drive is mounted on
            if os.path.islink(self.usb_link) and os.path.dirname(root) != os.path.realpath(self.usb_root):
                raise ApiError(404, "no USB drive is mounted")
        else:
            root = os.path.realpath(where)
        paths = [f for f in (os.path.realpath(f) for f in files)
                 if os.path.dirname(f) == root and f.lower().endswith(PLAYLIST_EXTENSIONS) and valid_name(os.path.basename(f))]
        if not paths:
            raise ApiError(404, "no playable files for that preset")
        ending = self._ending(body, "loop" if preset["loop"] else "stop")
        self._start_list(paths[:PRESET_MAX_FILES], ending, self._shuffle_flag(body))
        return {"playing": name, "files": len(paths[:PRESET_MAX_FILES])}

    # ---- sources 2 to N (D101) ------------------------------------------------------------------------------------
    SOURCE_ONLY_CLIPS = ("only clips play to Source 2 and up for now; %s plays on Source 1: choose Source 1 under "
                         "Play to, or a clip")

    def _source_target(self, body):
        """The source a play names (1 to 8), 1 without the key."""
        from . import mapper as mapper_mod
        k = body.get("source", 1)
        if isinstance(k, bool) or not isinstance(k, int) or not 1 <= k <= mapper_mod.MAX_SOURCES:
            raise bad("source must be 1 to %d" % mapper_mod.MAX_SOURCES)
        return k

    def _source_count(self):
        fn = getattr(self.player, "sources", None)        # a player of before D101 (or a stand-in) has Source 1 only
        return self._player_call(fn) if fn is not None else 1

    def _need_source(self, k):
        n = self._source_count()
        if n < 2:
            raise ApiError(409, "Source %d needs the New renderer (System > Renderer); classic mpv has Source 1 only" % k)
        if k > n:
            raise ApiError(409, "this node runs %d sources; Source %d is not one of them" % (n, k))

    def _source_rows(self):
        """The sources as the panel shows them: a clip by its file name only, never a path."""
        fn = getattr(self.player, "sources_state", None)
        rows = self._player_call(fn) if fn is not None else [{"source": 1, "idle": not self._player_call(self.player.status).get("path"),
                                                              "path": self._player_call(self.player.status).get("path"),
                                                              "height": None, "pause": False}]
        chains = getattr(self, "chains", None)
        gens = chains.generators() if chains is not None else {}           # one look a request (the review of #171)
        out = []
        for r in rows:
            shader = gens.get(r["source"]) if r["source"] > 1 else None
            # a shader that is a source's picture (D106 step d) is said by its name, as a clip is
            out.append(dict(r, path=None, name=shader or (os.path.basename(r["path"]) if r.get("path") else None),
                            idle=r["idle"] and not shader, shader=shader))
        return out

    def play_to_source(self, body, k, device, client):
        """A clip, by name or by a clip pad, played on source k (2 to N): a cut, with no sound, and nothing else on the
        screen changes (source 1 plays on). The Owner's and an Operator's (a Guest's play form has no "source").
        On the New renderer a shader, by name or by a shader pad, plays there too, as the source's picture (D106
        step d). Anything else (an NDI source, a render cue, a stream, a slideshow, the capture input, and a shader
        on classic) is refused with plain words: those play on Source 1 only."""
        for kind, words in (("preset", "a preset"), ("stream", "a stream"), ("slideshow", "a slideshow"),
                            ("capture", "the capture input"), ("ndi", "an NDI source"), ("usb_drive", "a USB drive's list"),
                            ("usb", "a clip from a USB drive")):
            if kind in body:
                raise ApiError(409, self.SOURCE_ONLY_CLIPS % words)
        chains = getattr(self, "chains", None)
        native = chains is not None and bool(getattr(self.player, "native_chains", lambda: False)())
        if "shader" in body:
            if not native:
                raise ApiError(409, self.SOURCE_ONLY_CLIPS % "a shader")
            self._need_source(k)
            out = chains.put_generator(k, body["shader"], body.get("shader_preset"))
            self.log("nxlx-web: source %d plays the shader %s, by device %s (%s, from %s)"
                     % (k, json.dumps(body["shader"]), (device or {}).get("id"), (device or {}).get("role"), client))
            return out
        if "pad" in body:
            pad = body["pad"]
            if not (isinstance(pad, list) and len(pad) == 2 and all(isinstance(x, int) and not isinstance(x, bool) for x in pad)):
                raise bad("pad must be [bank, index]")
            banks = self.settings.data["pads"]["banks"]
            if not (0 <= pad[0] < len(banks) and 0 <= pad[1] < len(banks[pad[0]]["pads"])):
                raise bad("no such pad")
            held = banks[pad[0]]["pads"][pad[1]]
            if self.pad_shader(held) and native:
                # a shader pad to Source 2 and up (D106 step d): the shader is that source's picture. A pad whose
                # preset is gone plays with the shader's own start and says so, as on Source 1 (_play_shader_pad)
                self._need_source(k)
                sid, preset = self.pad_shader(held)
                note = None
                self.shaders._need()
                try:
                    self.shaders._path(sid)
                except ApiError as e:
                    if e.status != 404:
                        raise
                    raise ApiError(404, "this pad's shader, %s, is not on the node any more (deleted or renamed): choose another for the pad" % sid)
                if preset is not None:
                    try:
                        preset = self._shader_preset(sid, preset)
                    except ApiError:
                        note = "this pad's preset, %s, is gone: the shader starts as it does by itself. Choose a preset for the pad again" % preset
                        preset = None
                out = chains.put_generator(k, sid, preset)
                if note:
                    out = dict(out, note=note)
                self.log("nxlx-web: source %d plays the shader of pad %s, by device %s (%s, from %s)"
                         % (k, pad, (device or {}).get("id"), (device or {}).get("role"), client))
                return out
            for test, words in ((self.pad_shader, "this pad's shader"), (self.pad_ndi, "this pad's NDI source"),
                                (self.pad_render, "this pad's render cue")):
                if test(held):
                    raise ApiError(409, self.SOURCE_ONLY_CLIPS % words)
            name = held.get("file")
            if not name:
                raise bad("pad is empty")
            if "ending" not in body and "loop" not in body:
                body = dict(body, ending=held.get("ending", "loop"))
        else:
            name = body.get("file")
        path = self.resolve_media(name)
        if not path.lower().endswith(PLAYLIST_EXTENSIONS):
            # a sound file plays on a source with no sound track and no picture: black and silent (review of #153)
            raise ApiError(409, self.SOURCE_ONLY_CLIPS % "a sound file")
        ending = self._ending(body, "loop")
        if ending == "next":
            ending = "stop"
        self._need_source(k)
        if chains is not None:
            # a clip takes the shader's place (D106 step d): the clip loads first and the shader comes off after it,
            # so a cut never shows black between them, under the chains' lock so no shader goes on in between
            with chains._lock:
                had = (k, 0) in chains._seen()
                self._player_call(self.player.play_to, k, [path], ending)
                if had:
                    self._player_call(self.player.chain_clear, k, 0)
        else:
            self._player_call(self.player.play_to, k, [path], ending)
        self.log("nxlx-web: source %d plays %s, by device %s (%s, from %s)"
                 % (k, json.dumps(name), (device or {}).get("id"), (device or {}).get("role"), client))
        out = {"playing": name, "source": k}
        warning = self._source_warning(k)
        if warning:
            out["warning"] = warning
        return out

    def _source_warning(self, k, wait=1.0):
        """The warning about load (renderer.source_warning), once the clip's height is known (at most `wait` s)."""
        from . import renderer as renderer_mod
        if not tiers_mod.small(self.board.get("kind")):
            return None
        deadline = time.monotonic() + wait
        while True:
            rows = self._player_call(self.player.sources_state)
            mine = [r for r in rows if r["source"] == k]
            if (mine and mine[0]["height"]) or time.monotonic() >= deadline:
                return renderer_mod.source_warning(rows, k, self.board.get("kind"))
            time.sleep(0.1)

    def get_sources(self, body, device, client):
        """{"count", "cap", "sources": [{"source", "idle", "name", "height", "pause"}], "warning"}: what each source
        plays (D101). On classic mpv: one source."""
        from . import renderer as renderer_mod
        rows = self._source_rows()
        warning = None
        for r in rows:
            if r["source"] > 1 and not r["idle"]:
                warning = warning or renderer_mod.source_warning(rows, r["source"], self.board.get("kind"))
        return {"count": len(rows), "cap": renderer_mod.source_cap(self.board.get("kind")),
                # "shader" only where a shader is a source's picture (D106 step d): every other row is as it was
                "sources": [dict({k: r[k] for k in ("source", "idle", "name", "height", "pause")}, **({"shader": r["shader"]} if r.get("shader") else {}))
                            for r in rows],
                "warning": warning}

    def set_sources(self, body, device, client):
        """{"source": 2 to N, "action": "stop"}: that source stops and is idle (D101). Source 1 stops with the
        panel's own Stop, as always. The Owner's and an Operator's."""
        if set(body) != {"source", "action"} or body.get("action") != "stop":
            raise bad("send source and action: stop")
        k = self._source_target(body)
        if k == 1:
            raise bad("Source 1 stops with Stop")
        self._need_source(k)
        self._player_call(self.player.stop_source, k)
        self.log("nxlx-web: source %d stopped, by device %s (%s, from %s)" % (k, (device or {}).get("id"), (device or {}).get("role"), client))
        return self.get_sources({}, device, client)

    def play(self, body, device, client):
        """A play (see _play_one). A play of Source 1 that was taken is remembered, in memory only and never saved, so that Play
        after a Stop can start it again (the owner, 2026-11-11: Play restarts the last clip). One reference is replaced at a
        time, which needs no lock."""
        out = self._play_one(body, device, client)
        if isinstance(body, dict) and ("source" not in body or self._source_target(body) == 1):
            self._last_play = copy.deepcopy(body)
            self._last_play_mark = self.transitions.generation()
        return out

    def play_for_new_screen(self):
        """The player started again because a screen came, and what was played before nobody could see: play it, from its
        start, if it is still the newest wish (no Stop, shader or other play since). True when something plays or was
        started; False when there is nothing to bring back. Called by the autostart's watch."""
        if (self._player_call(self.player.status) or {}).get("path"):
            return True                         # somebody was quicker: theirs stays
        if self._last_play is None or self._last_play_mark != self.transitions.generation():
            return False
        self.replay(None, "a screen that came")
        self.log("nxlx-web: a screen came and the player started again: what was played before it plays from its start")
        return True

    def replay(self, device, client):
        """Play again what was last played on Source 1, from its start (a clip, a pad's clip, or a list from its first clip)."""
        body = self._last_play
        if body is None:
            raise ApiError(409, "nothing to play again: start a pad or a clip first")
        return self.play(copy.deepcopy(body), device, client)

    def _play_one(self, body, device, client):
        if "source" in body:
            k = self._source_target(body)
            if k != 1:
                return self.play_to_source(body, k, device, client)
            body = {key: v for key, v in body.items() if key != "source"}     # Source 1: the play it always was
        if "preset" in body:
            return self.play_preset(body, body["preset"])
        if "stream" in body:
            return self.play_stream(body)
        if "slideshow" in body:
            return self.play_slideshow(body)
        if "capture" in body:
            return self.play_capture(body)
        if "ndi" in body:
            return self.play_ndi(body)
        if "usb_drive" in body:
            return self.play_usb_drive(body)
        if "pad" in body:
            pad = body["pad"]
            if not (isinstance(pad, list) and len(pad) == 2 and all(isinstance(x, int) and not isinstance(x, bool) for x in pad)):
                raise bad("pad must be [bank, index]")
            banks = self.settings.data["pads"]["banks"]
            if not (0 <= pad[0] < len(banks) and 0 <= pad[1] < len(banks[pad[0]]["pads"])):
                raise bad("no such pad")
            held = self.pad_shader(banks[pad[0]]["pads"][pad[1]])
            if held:                    # before anything is claimed: see _play_shader_pad
                return self._play_shader_pad(held, device)
            source = self.pad_ndi(banks[pad[0]]["pads"][pad[1]])
            if source:                  # before anything is claimed, too: play_ndi claims for itself
                return self._play_ndi_pad(source, device)
            cue = self.pad_render(banks[pad[0]]["pads"][pad[1]])
            if cue:                     # a render cue (D94): sent, and the node's picture through play_ndi if asked
                if policy.is_guest(device):
                    raise ApiError(403, policy.RENDER_PAD_TEXT)
                return self.render_fire(cue, device)
            name = banks[pad[0]]["pads"][pad[1]]["file"]
            if not name:
                raise bad("pad is empty")
            if "ending" not in body and "loop" not in body:
                body = dict(body, ending=banks[pad[0]]["pads"][pad[1]].get("ending", "loop"))
        elif "usb" in body:
            name = body["usb"]
        else:
            name = body.get("file")
        path = self.resolve_usb(name) if "usb" in body and "pad" not in body else self.resolve_media(name)
        ending = self._ending(body, "loop")
        if ending == "next":
            ending = "stop"            # one clip: there is no next
        loop = ending == "loop"
        transition = self.settings.data["mix"]
        status = self._player_call(self.player.status)
        playing = status.get("running")
        # Nothing on the screen (stopped, black, at power-up) and a timed transition chosen: nothing to blend from, so the
        # clip comes up from black over the Mix's duration (D173) instead of the cut it was. Asked before anything loads.
        black = self._black_start(status)
        # This play is the newest wish from here on, and whatever is asked for after it (another play of any kind,
        # a Stop) is newer. Two things are one step under the player's own lock: the screen is claimed, so that a
        # shader rotation or a generator's queued change, which hold the epoch from before, are refused by the
        # player from now on (with a dip or a still the clip loads later); and the ticket is taken. A generator that
        # got the lock first has had its turn and this play is newer than it; one that comes after is refused and
        # never becomes a newer wish. So a rotation never beats a tap. The ticket is taken here, in the caller,
        # before any thread is started and before any wait for another play's still.
        player_lock = self._player_lock()
        claim = getattr(self.player, "claim_screen", None)
        with player_lock:
            if claim:
                claim()
            ticket = self.transitions.claim()
        tapped = self._level_mark()         # a wish for the level that comes after this is newer than the tap (see _show_level)
        faded_out = getattr(self.fader, "label", None) == "out"     # the operator's Fade out: the screen is dark or going dark
        # A fade still running from an earlier action must not darken the new clip: the fader is taken when the clip
        # loads (in `start`), not here at the tap. A clip that is overtaken before it loads (its still was being
        # taken, a Next came) would otherwise have stopped a Fade in half way with nobody to finish it (found by
        # the stress test).

        kind = transitions_mod.named(transition)
        # A crossfade, a wipe or a slide lays a still of the screen over the new clip (mctl/transitions.py). A screen
        # that is dark (Blackout, a picture faded out) has nothing to blend from, as the dip skips itself there.
        # Where the box cannot do one it dips; where the still itself fails, time has passed already and the clip
        # is cut to. Whether anything is loaded in the player is the still's own first question.
        # On mctl-render with two video layers (D98) a crossfade from a plain clip is the renderer's own, and on one that
        # says so (D111) a wipe or a slide too: no still, no freeze, both pictures play, and the box never gives up on it
        # for a slow still. Out of a generator or a live input, D71's still as on classic (it works on mctl-render too;
        # _layered_fade).
        blend = layered = False
        if kind in transitions_mod.STYLES and black is None:
            if playing and not self.mix["blackout"] and self.mix["opacity"] > 0 and not faded_out:
                if self._layered_fade(kind=kind):
                    layered = True
                elif self.transitions.look() or self.access_on_screen():
                    kind = "dip"
                else:
                    blend = True
        if not blend:
            self.transitions.end()
        dip = kind == "dip" and not self.mix["blackout"]
        # After the operator's Fade out there is no picture to blend from: a crossfade, a wipe or a slide then
        # brings the new clip up from black as the dip does (it used to snap to full brightness at once).
        rise = dip or (kind in transitions_mod.STYLES and faded_out and not self.mix["blackout"])
        if self.pinscreen is not None:
            self.pinscreen.clear()          # an on-screen pairing PIN goes at the tap, as it always did

        darkened = []                       # [token] once the fader was taken and the level put to 0 for a fade from black (D173)

        def start(token=0, mark=tapped):
            """Load the clip, if this play is still the newest wish. True if it was loaded. The picture's level is
            then set, unless somebody has taken the fader since `mark` (the tap; for a dip, its own way down): a
            Blackout, a fade or an opacity change that came meanwhile is the newer wish for the level."""
            try:
                # Newest wins. The look and the load are one step under the player's own lock, which every way of
                # playing and Stop take for their own change: whoever became the newest wish before this look is
                # seen here and nothing is loaded, and whoever becomes it after waits for this lock and comes after
                # this clip. No window is left between the look and the load.
                with player_lock:
                    if not self.transitions.newest(ticket):
                        self.transitions.abandon(token)
                        return False
                    if black is not None:
                        darkened.append(self._darken(mark))
                        if darkened[0] is not None:
                            mark = darkened[0]      # the level's wish below is asked from this taking on
                    if layered:
                        # the renderer's own over the Mix's duration; a cut where it cannot or would not
                        self._player_call(self.player.play, [path], loop, None, False, self.spawn, ending, None, transition["duration"], kind)
                        refused = getattr(self.player, "fade_refused", "")
                        if refused and isinstance(refused, str):
                            self.log("nxlx-web: no %s on the new renderer, a cut instead: %s" % (kind, refused))
                    else:
                        self._player_call(self.player.play, [path], loop, None, False, self.spawn, ending)
                # This clip plays now, so a live input that was on the screen is not shown any more and its helper
                # goes (see _stop_capture for how it is decided; not by "is this still the newest wish": a Next a
                # moment later is newer, and the helper would have stayed with the device open).
                self._stop_capture()
                self._stop_ndi()                # the same for the NDI helper (_stop_ndi decides by the same rule)
                self._hold_speed(False)         # a clip, not a live source: the Mix speed is the player's again
                # The level, by the one rule (see _show_level): only if nobody has taken the fader since the mark.
                # The look and the write are one step under the lock a level is written under, so a Blackout that
                # comes at this moment either was seen or comes after and has the last word.
                current = getattr(self.fader, "current", None)
                with self._levels():
                    if mark is None or current is None or current(mark):
                        if black is not None and darkened and darkened[0] is not None and not self.mix["blackout"]:
                            # onto an empty screen: from black over the Mix's duration (D173)
                            self._rise_from_black(black)
                        elif rise and not self.mix["blackout"]:
                            self._apply_opacity(0)
                            self._ramp_up(0, transition["duration"] / 2)
                        elif not self.mix["blackout"] and self._rising():
                            pass                # a rise from black runs (D173): it goes on, the level does not jump to full
                        else:
                            self.fader.cancel()
                            self._apply_opacity(0 if self.mix["blackout"] else self.mix["opacity"])
            except BaseException:
                # Whatever it was: no still stays over a clip that did not start, and the old clip, which the still
                # froze, plays on. A level darkened for a fade from black goes back.
                self.transitions.abandon(token)
                if darkened and darkened[0] is not None:
                    self._level_back(darkened[0])
                raise
            self.transitions.run(token, transition["duration"])
            return True

        def lit():
            """Asked by the still just before it is laid down: is the screen still one to blend from?"""
            return not self.mix["blackout"] and self.mix["opacity"] > 0 and getattr(self.fader, "label", None) != "out"

        def blended():
            """The still, then the clip under it. The still takes time and nothing waits for it, so the ticket says
            what came meanwhile: after a newer wish (a Stop, any other play) nothing is loaded; after an end() the
            clip loads without the blend."""
            return start(self.transitions.hold(kind, ticket, lit, transition["duration"]))

        loaded = True
        if blend and isinstance(device, dict) and device.get("id") in CONTROLLERS:
            # A controller's actions come one after the other on one thread (MIDI, OSC, DMX, a Room scene): a pad
            # that waited here for its still would hold the same controller's Blackout or Stop behind it. So the
            # still and the clip are another thread's, as the clip after a dip's way down already is.
            def later():
                try:
                    blended()
                except Exception as e:
                    self.log("nxlx-web: a clip played from a controller did not start: %s" % e)
            threading.Thread(target=later, name="transition-play", daemon=True).start()
            return {"playing": name, "pending": True}       # asked for, not loaded yet: see the manual
        elif blend:
            loaded = blended()
        elif playing and dip and not faded_out:
            # The clip hangs on the ramp's end and on its being cut short alike. Before, it hung on the end only:
            # a Blackout, a fade, a Reset or an opacity change during the way down (a MIDI fader that moves) took
            # the fader, and the tapped clip was silently never loaded. Now it loads then as a cut, at the level
            # that action set; only a newer play or a Stop drops it, by the ticket.
            # (After the operator's Fade out there is no way down to go: the screen is dark. The clip comes up
            # from black by the branch below. The way down used to begin at the mix's level: a flash.)
            way_down = []

            def dipped(cut_short=False):
                """The dip's clip, on the fader's thread. If it does not load (a newer wish overtook it, or the
                load failed) and nobody has taken the fader since the way down, the picture is still at the dark
                the dip left it at with nobody to bring it back: the level goes back to what the mix says. That
                covers every newer wish, also one that does not touch the fader (Next, Previous) and any added
                later."""
                try:
                    done = start(mark=way_down[0])
                except Exception as e:
                    done = False
                    self.log("nxlx-web: a clip did not start after its dip to black: %s" % e)
                if not done:
                    self._level_back(way_down[0])
            current = getattr(self.fader, "current", None)
            with self._levels():        # the ramp's first step waits for this: its token is noted before any callback can run
                # only if nobody has taken the fader since the tap: a Fade out that came between the two is the
                # newer wish for the level, and the way down must not take its place
                if tapped is None or current is None or current(tapped):
                    way_down.append(self.fader.ramp(self.mix["opacity"], 0, transition["duration"] / 2, then=dipped, cancelled=lambda: dipped(True)))
            if not way_down:
                loaded = start()        # no dip: the clip loads now, and the level stays as that wish set it
                return {"playing": name} if loaded else {"playing": None, "superseded": name}
            return {"playing": name, "pending": True}       # asked for, not loaded yet, as a controller's blend
        else:
            loaded = start()
        if not loaded:
            # Something newer was asked for while this clip's still was taken (or between its claim and its load):
            # this clip is not what plays. What plays is not asked of the player here; the status says.
            return {"playing": None, "superseded": name}
        return {"playing": name}

    def _need_streams(self):
        if not self.registry.enabled("inputs-srt"):
            raise ApiError(409, "turn on the Streams module in System first")

    def play_stream(self, body):
        self._need_streams()
        sid = body.get("stream")
        match = [s for s in self.settings.data["streams"] if s["id"] == sid]
        if not match:
            raise ApiError(404, "no such stream")
        mark = self._level_mark()
        black = self._black_start()          # from stopped with a timed transition: it fades in from black (D173 addendum)
        token = self._darken(mark) if black is not None else None
        try:
            self._as_newest("another play", self.player.play, [match[0]["url"]], False, None, False, self.spawn)
        except BaseException:
            if token is not None:
                self._level_back(token)
            raise
        self._live_rise(token, black, mark)
        self._started_playing(live=True)
        return {"playing": match[0]["name"]}

    def get_streams(self, body, device, client):
        self._need_streams()
        return {"streams": [{"id": s["id"], "name": s["name"], "url": streams_mod.redact(s["url"]),
                             "has_login": streams_mod.redact(s["url"]) != s["url"]}
                            for s in self.settings.data["streams"]],
                "schemes": list(streams_mod.SCHEMES)}

    def set_streams(self, body, device, client):
        """Add or remove one stream. Saved addresses are never sent back to the panel, so an edit
        cannot round-trip a hidden password."""
        self._need_streams()
        action = body.get("action")
        with self.settings.lock:
            items = list(self.settings.data["streams"])
            try:
                if action == "add":
                    if len(items) >= streams_mod.MAX_STREAMS:
                        raise bad("at most %d streams" % streams_mod.MAX_STREAMS)
                    items.append(streams_mod.new_entry(body.get("name"), body.get("url")))
                elif action == "remove":
                    if not any(s["id"] == body.get("id") for s in items):
                        raise ApiError(404, "no such stream")
                    items = [s for s in items if s["id"] != body.get("id")]
                else:
                    raise bad("action must be add or remove")
            except streams_mod.StreamError as e:
                raise bad(str(e))
            self.settings.data["streams"] = items
            self.settings.save()
        return self.get_streams({}, device, client)

    def fx_off(self):
        """Take every FX of source 1 off: the effect (slot 1) and, on the New renderer, the chain (slots 2 and up).
        For a Stop that must leave a clean screen (D165). Returns what could not be done, in plain words (empty when
        all went); each failure is also logged."""
        problems = []
        try:
            self.effects.off(why=STOP_CLEARS if self.effects.current() is not None else None)
        except Exception as e:
            problems.append("the effect could not be taken off (%s)" % (getattr(e, "message", None) or e))
        try:
            native = getattr(self.player, "native_chains", None)      # (a player with no chains at all: nothing to take off)
            if native is not None and native():
                self.chains.off({"source": 1})
        except Exception as e:
            problems.append("the chain of source 1 could not be taken off (%s)" % (getattr(e, "message", None) or e))
        for line in problems:
            self.log("nxlx-web: Stop: %s" % line)
        return problems

    def control(self, body, device, client):
        action = body.get("action")
        p = self.player
        if action == "replay":
            if set(body) != {"action"}:
                raise bad('send {"action": "replay"}')
            return self.replay(device, client)
        if action == "pause":
            value = body.get("value")
            if value is not None and not isinstance(value, bool):
                raise bad("value must be true, false or null")
            # Play and pause are one button (the owner, 2026-11-11): the toggle, with nothing loaded after a Stop, plays the
            # last clip again. A pause or a play asked for by value never starts anything.
            if value is None and not (self._player_call(p.status) or {}).get("path"):
                self.replay(device, client)               # (a 409 "nothing to play again" when nothing is remembered)
                return {"paused": False, "replayed": True}
            return {"paused": self._player_call(p.pause, value)}
        if action == "seek":
            self._player_call(p.seek, number(body, "value", -3600, 3600))
        elif action == "speed":
            value = number(body, "value", 0.1, 4)
            with self._speed_lock:                 # one step with _hold_speed: a play cannot come between the look and the call
                if self._speed_held:               # a live source plays: the speed is kept for the next clip, not applied
                    self.levels["speed"] = float(value)
                    return {"ok": True, "speed_held": True}
                self._player_call(p.speed, value)
                self.levels["speed"] = float(body["value"])
        elif action == "volume":
            self._player_call(p.volume, number(body, "value", 0, VOLUME_MAX))
            self.levels["volume"] = float(body["value"])
        elif action == "opacity":
            value = number(body, "value", 0, 100)
            self.transitions.end()
            # Taken once before the lock: a ramp whose steps wait for a player that does not answer holds the lock
            # for a whole answer time at each step, and must stop taking it now, not when this gets its turn (locks
            # are not handed over in order). Then the value, the fader and the level as one step (Fader.stepping).
            self.fader.cancel()
            with self._levels():
                self.mix["opacity"] = value
                if not self.mix["blackout"]:
                    self.fader.cancel()
                    self._player_call(p.opacity, round(self.mix["opacity"] * 2.55))
        elif action == "size":
            self.mix["size"] = number(body, "value", 1, 200)
            self._player_call(p.size, self.mix["size"])
        elif action == "position":
            self.mix["position"] = number(body, "value", -100, 100)
            self._player_call(p.position, self.mix["position"] * 10, self.mix["position_y"] * 10)
        elif action == "position_y":
            self.mix["position_y"] = number(body, "value", -100, 100)
            self._player_call(p.position, self.mix["position"] * 10, self.mix["position_y"] * 10)
        elif action in ("flip_h", "flip_v"):
            # "toggle" (a controller's button, D75): the other state, from the mix in memory
            value = (not self.mix[action]) if body.get("value") == "toggle" else body.get("value")
            if not isinstance(value, bool):
                raise bad("value must be true or false")
            self.mix[action] = value
            self._player_call(p.flip, action == "flip_h", value)
        elif action == "rotate":
            if body.get("value") == "toggle":       # the next quarter turn, round and round
                body = dict(body, value=(self.mix["rotate"] + 90) % 360)
            degrees = number(body, "value", 0, 270, integer=True)
            if degrees not in (0, 90, 180, 270):
                raise bad("rotation must be 0, 90, 180 or 270")
            self.mix["rotate"] = degrees
            self._player_call(p.rotate, degrees)
        elif action in ("loop", "mute"):
            value = body.get("value")
            if value == "toggle":                   # the other state: the player is asked what it has (one question)
                st = self._player_call(p.status)
                value = (not st.get("muted")) if action == "mute" else \
                    not ((st.get("loop_file") or "no") != "no" or (st.get("loop_playlist") or "no") != "no")
            if not isinstance(value, bool):
                raise bad("value must be true or false")
            self._player_call(p.loop if action == "loop" else p.mute, value)
        elif action == "stop":
            # The performer's Stop (the panels, MIDI, OSC, DMX, sync) leaves the FX as they are (D165): the effect and
            # source 1's chain, with their values and in their order. {"fx": "off"} is the Stop of an unattended
            # caller (a schedule entry, a room scene, a factory reset): it gives a clean screen, the FX taken off too.
            if "fx" in body and body["fx"] != "off":
                raise bad('fx must be "off" (or left out: Stop then leaves the FX on)')
            self._stop_screen()
            self._stop_capture()
            self._stop_ndi()
            self._hold_speed(False)         # nothing live plays any more: the Mix speed is the player's again
            self.shaders.tidy()             # the text of a shader that was on does not stay in the runtime folder
            if body.get("fx") == "off":
                problems = self.fx_off()
                if problems:
                    raise ApiError(503, "the screen was stopped, but " + "; ".join(problems))
        elif action == "seek_to":
            self._player_call(p.seek_to, number(body, "value", 0, 24 * 3600))
        elif action == "shuffle":
            self._player_call(p.shuffle)
        elif action in ("next", "prev"):
            # the operator asked for another clip: a blend ends, and a clip on its way is the older wish
            if not self._as_newest("another clip", p.playlist_step, action == "next"):
                raise ApiError(409, "no %s clip in the playlist" % ("next" if action == "next" else "previous"))
        elif action == "volume_step":
            self._player_call(p.volume_step, number(body, "value", -50, 50))
            self.levels["volume"] = min(float(VOLUME_MAX), max(0.0, self.levels["volume"] + float(body["value"])))
        elif action == "reset":
            flipped = [k for k in ("flip_h", "flip_v") if self.mix[k]]
            self.mix.update(size=100, position=0, position_y=0, rotate=0, flip_h=False, flip_v=False)     # the opacity: below, in its lock
            for k in flipped:
                self._player_call(p.flip, k == "flip_h", False)
            self.transitions.end()
            # During a blackout the screen must stay dark: reset changes the stored mix, not the picture.
            self.fader.cancel()                 # once before the lock, as for the Opacity slider
            with self._levels():
                self.mix["opacity"] = 100
                self.fader.cancel()
                self._player_call(p.opacity, 0 if self.mix["blackout"] else 255)
            for fn, arg in ((p.size, 100), (p.position, 0), (p.speed, 1), (p.rotate, 0)):
                self._player_call(fn, arg)
            self.levels["speed"] = 1.0
        else:
            raise bad("unknown action")
        return {"ok": True}

    def blackout(self, body, device, client):
        on = body.get("on")
        if not isinstance(on, bool):
            raise bad("on must be true or false")
        try:
            self.fader.cancel()                 # once before the lock, as for the Opacity slider: the dark must not wait
            # The switch, the fader and the level are one step (see Fader.stepping): a Fade in that meets a Blackout
            # either comes first and is ended by it, or comes after and ends it. (Found by the stress test: with the
            # switch outside, a Fade in's ramp could go up under a Blackout that the mix said was on.)
            with self._levels():
                self.mix["blackout"] = on
                self.fader.cancel()
                self._player_call(self.player.opacity, 0 if self.mix["blackout"] else round(self.mix["opacity"] * 2.55))
        finally:
            # After the picture went dark, not before: ending a transition can wait for a still that is being
            # taken, and the dark must not wait with it. (A still taken meanwhile is not laid down: it sees the end.)
            self.transitions.end()
        return {"blackout": on}

    def fadeout(self, body, device, client):
        seconds = number(body, "seconds", 0.1, 30)
        self._player_call(self.player.status)
        self.transitions.end()
        self.fader.cancel()                     # once before the lock, as the other four wishes for a level do
        with self._levels():
            # Under Blackout the screen is dark already and there is nothing to fade: a ramp would begin at the
            # mix's level and show the picture during a Blackout (older than the transitions; found by the stress
            # test). One step with the look, so a Blackout that comes now ends the ramp or is seen by it.
            if not self.mix["blackout"]:
                self.fader.ramp(self.mix["opacity"], 0, seconds, label="out")
        return {"ok": True}

    def fadein(self, body, device, client):
        """From black (a blackout, or a faded-out picture) up to the mix opacity over `seconds`. The legacy panel had
        a fade in; until now the only way back from black here was an instant Show."""
        seconds = number(body, "seconds", 0.1, 30)
        self._player_call(self.player.status)
        self.transitions.end()
        self.fader.cancel()                     # once before the lock, as for the Opacity slider
        with self._levels():                    # the switch, the level and the ramp as one step, as in blackout()
            self.mix["blackout"] = False
            self._apply_opacity(0)
            self._ramp_up(0, seconds, label="in")
        return {"ok": True}

    def shader_play(self, body, device, client):
        """Show one shader by its id, as the Shaders screen's Play does. From a controller (OSC's /mctl/shader, D75)
        it goes the way a pad's shader goes from a controller (D73, _play_shader_pad): what can be said at once is
        said, and the tap is queued for the engine's worker, so the thread that reads the controller never waits
        while the GPU looks at a shader. From the panel it is the engine's own call, as before."""
        if isinstance(device, dict) and device.get("id") in CONTROLLERS:
            sid = body.get("id")
            if not isinstance(sid, str) or set(body) - {"id", "preset"}:
                raise bad("a controller names a shader by its id, with a preset or without")
            return self._play_shader_pad((sid, body.get("preset")), device)
        return self.shaders.api_play(body, device, client)

    def fade(self, body, device, client):
        """The one fade button (D75): fades out, and at the next press in. Which of the two is decided here, from what
        the screen is doing, not from a count of presses, so it stays right when a fade was started somewhere else
        (the old two calls, a controller, OSC, a Room scene), when Blackout was used and when a play brought the
        picture back. The picture is DOWN when the operator's Fade out is on (its ramp runs, or the screen is black
        from it: the fader's label is "out") or when Blackout is on; then this fades in, which also ends the
        Blackout, as Fade in always did. Otherwise it fades out. Answers which it did.
        The fader is taken first (a ramp that runs stops), which keeps what it was doing; the decision is made inside
        the lock a level is written under, from that (Fader.was), so presses that meet are judged one after another.
        A press in the middle of a ramp turns round FROM WHERE THE PICTURE IS: the new ramp starts at the level the
        old one had reached, not at black and not at full."""
        seconds = number(body, "seconds", 0.1, 30) if "seconds" in body else 2.0
        self._player_call(self.player.status)
        self.transitions.end()
        self.fader.take()                       # before the lock, as the other wishes for a level do
        with self._levels():
            was, at = self.fader.was()
            down = was == "out" or self.mix["blackout"]
            if down:
                start = at if was == "out" and at is not None and not self.mix["blackout"] else 0
                self.mix["blackout"] = False
                if start == 0:
                    self._apply_opacity(0)
                self._ramp_up(min(start, self.mix["opacity"]), seconds, label="in")
            else:
                start = at if was == "in" and at is not None else self.mix["opacity"]
                self.fader.ramp(min(start, self.mix["opacity"]), 0, seconds, label="out")
        return {"ok": True, "fade": "in" if down else "out"}

    def test_tone(self, body, device, client):
        """5 seconds of a 440 Hz tone on the left, the right or both speakers, through the chosen sound output."""
        channel = body.get("channel")
        tones = getattr(self.player, "TEST_TONES", {})
        if channel not in tones:
            raise bad("channel must be left, right or both")
        self._as_newest("another play", self.player.play, [tones[channel]], False, None, False, self.spawn, "stop")
        self._started_playing()
        return {"test_tone": channel}

    def media_info(self, body, device, client):
        """What is in a clip: {"name": file} from the media folder or {"usb": "LABEL/file"}."""
        from . import probe
        path = self.resolve_usb(body.get("usb")) if "usb" in body else self.resolve_media(body.get("name"))
        try:
            info = probe.probe(path, getattr(self.player, "mpv_bin", "mpv"))
        except probe.ProbeError as e:
            raise ApiError(422, str(e))
        hz = self._output_hz()
        info["advice"] = probe.advice(info, self.board["kind"], hz)
        info["output_hz"] = hz
        return info

    def system_info(self, body, device, client):
        """Versions, storage and screens: the old Settings and Display tabs' information buttons."""
        import platform
        import shutil
        from . import __version__
        try:
            du = shutil.disk_usage(self.media_dir)
            disk = {"total": du.total, "used": du.used, "free": du.free}
        except OSError:
            disk = None
        screens = []
        for c in hardware.drm_connectors():
            if c["connector"].lower().startswith("writeback"):
                continue                      # an internal capture path of the display chip, not a socket on the box
            modes = []
            for m in c["modes"]:
                if m not in modes:
                    modes.append(m)
            screens.append({"connector": c["connector"], "connected": c["status"] == "connected", "modes": modes[:24]})
        out = {"version": __version__, "mpv": self._mpv_version(), "os": hardware.os_release().get("name", ""),
               "kernel": platform.release(), "board": self.board.get("model") or self.board.get("kind"),
               "disk": disk, "screens": screens, "output": None, "clock": self.clock_status(),
               "system_actions": self.sysd is not None}
        try:
            size = self.player.osd_size()
            fps = self.player.ipc.request("get_property", "display-fps")
            if size:
                out["output"] = {"width": size[0], "height": size[1], "refresh": round(fps, 2) if isinstance(fps, (int, float)) else None}
        except (PlayerError, AttributeError):
            pass
        return out

    def event(self, kind, text, who=None, urgent=None):
        """One line in the event log (D125); nothing when there is none, and never an error for the caller."""
        log = self.events
        if log is not None:
            try:
                log.add(kind, text, who, urgent)
            except Exception as e:
                self.log("nxlx-web: the event log: %s" % e)

    # --- feedback from the room (J-179, D147, mctl/feedback.py) ----------------------------------------
    FEEDBACK_ROLES = {"full": "owner", "live": "operator", "view": "guest"}

    @staticmethod
    def _playing_words(st):
        """One short plain sentence for what the screen shows, from the public status (no path, no address, no password)."""
        if not isinstance(st, dict) or not st.get("running"):
            return "nothing"
        if st.get("test_pattern"):
            words = "the test pattern"
        elif "shader" in st:
            words = ("the shader " + str(st["shader"])) if st.get("shader") else "a shader"
            if st.get("vibes"):
                words += " (Vibes)"
        elif st.get("capture"):
            words = "the capture input"
        elif st.get("ndi"):
            words = "an NDI source"         # never its name: that carries the sender's machine name
        elif st.get("test_tone"):
            words = "a test tone"
        elif st.get("stream"):
            words = "the stream " + str(st["stream"])
        elif isinstance(st.get("path"), str) and st["path"]:
            words = "a stream" if "://" in st["path"] else os.path.basename(st["path"])
        else:
            return "nothing"
        if st.get("effect"):
            words += " with the effect " + str(st["effect"])
        return words

    def _feedback_playing(self):
        """What plays on each output now: Source 1 from the public status, the other sources as the Sources list says them.
        Anything that cannot be read is left out; a note is never refused for it."""
        rows = []
        try:
            rows.append({"output": "Source 1", "playing": self._playing_words(self._public_player_status())})
        except Exception:
            pass
        try:
            for r in self._source_rows():
                if r.get("source", 1) > 1:
                    rows.append({"output": "Source %d" % r["source"], "playing": r.get("name") or "nothing"})
        except Exception:
            pass
        try:                                # the secrets the node knows (a stream's, a PIN) out of the words, as the text gets
            from . import boxcare as care_mod
            with self.settings.lock:
                data = copy.deepcopy(self.settings.data)
            secrets = self.boxcare._secrets(data)
            rows = [dict(r, playing=care_mod.scrub(r["playing"], secrets)) for r in rows]
        except Exception:
            rows = [r for r in rows if "://" not in r["playing"] and "@" not in r["playing"]]
        return rows

    def feedback_send(self, body, device, client):
        """{"face": "good" | "so-so" | "bad", "text"?: up to 1000 characters (longer is cut), "screen"?: the screen's name}: a note
        from whoever is paired, Guest included, whether guest controls are locked or not. A face alone is a whole note. The
        node adds its name and id, the time, what plays on each output and the sender's role; it keeps no device name, no
        device id and no address. One a session in five seconds, a Guest within the guest limit, and the node as a whole at most
        30 notes in ten minutes and 200 in a day (429 with retry_after)."""
        from . import feedback as fb
        store = self.feedback
        if store is None:
            raise ApiError(503, "feedback is not available on this node")
        if not isinstance(body, dict) or not set(body) <= {"face", "text", "screen"} or body.get("face") not in fb.FACES:
            raise bad("choose a face: good, so-so or bad")
        text, screen = body.get("text", ""), body.get("screen")
        if not isinstance(text, str) or not (screen is None or isinstance(screen, str)):
            raise bad("the words must be text")
        role = self.FEEDBACK_ROLES.get((device or {}).get("role"), "guest")
        try:
            self.guests.admit_note(device)                  # a Guest's own limit, as for his other actions (not the lock)
        except policy.Refused as e:
            raise ApiError(e.status, e.message, e.retry_after)
        node = {"name": socket.gethostname().split(".")[0].lower(), "id": getattr(self, "node_id", None) or ""}
        try:
            note = store.add((device or {}).get("id"), body["face"], text[:fb.TEXT_MAX], role, screen, node, self._feedback_playing())
        except fb.TooFast as e:
            raise ApiError(429, "wait a few seconds before sending more", e.wait)
        except fb.Busy as e:
            raise ApiError(429, str(e), e.wait)
        except OSError as e:
            raise ApiError(500, "could not save: %s" % (e.strerror or e))
        self.log("nxlx-web: feedback received: %s (sender's role: %s)" % (note["face"], role))
        return {"sent": True}

    # --- feedback from people with no login: the QR sticker (J-179 slice B, D147 addendum) ---------------
    VISITORS_OFF = "Feedback from people without a login is switched off on this node. Ask whoever runs the room."

    def visitors_on(self):
        """Is the Owner's switch for feedback without a login on? Off unless it was switched on: anything else kept is off."""
        with self.settings.lock:
            value = self.settings.data.get("feedback_visitors")
        return isinstance(value, dict) and value.get("on") is True

    def feedback_visitor(self, body, device, client):
        """POST /api/feedback/visitor, the one route with no login behind it for this (the page the QR sticker opens, GET
        /feedback). {"face": "good" | "so-so" | "bad", "text"?: up to 1000 characters (longer is cut)}: nothing else is read,
        no screen name. While the Owner's switch is off the answer is 403 and nothing is looked at. Held to its address
        (one note in 10 seconds, 10 in an hour: feedback.AddressLimit) and by the node-wide limits of the store. The node adds
        its name and id, the time and what plays on each output; the role kept is "visitor". The address is used for the limit
        in memory and kept nowhere: not in the note, and not in the access log, which names no address for this route or its page (server.NO_ADDRESS_LOG). The server has already asked for the X-MCTL-Request header, the JSON type, the same
        origin and a body of at most feedback.VISITOR_BODY_MAX bytes."""
        from . import feedback as fb
        store = self.feedback
        if store is None:
            raise ApiError(503, "feedback is not available on this node")
        if device is not None:                              # a controller, a support session or a paired device: they have their own way
            raise ApiError(403, "this is for people without a login; use the Feedback button on the Room screen")
        if not self.visitors_on():
            raise ApiError(403, self.VISITORS_OFF)
        if not isinstance(body, dict) or not set(body) <= {"face", "text"} or body.get("face") not in fb.FACES:
            raise bad("choose a face: good, so-so or bad")
        text = body.get("text", "")
        if not isinstance(text, str):
            raise bad("the words must be text")
        try:
            store.visitors.admit(client)
        except fb.TooFast as e:
            raise ApiError(429, str(e), e.wait)
        node = {"name": socket.gethostname().split(".")[0].lower(), "id": getattr(self, "node_id", None) or ""}
        try:
            store.add(None, body["face"], text[:fb.TEXT_MAX], "visitor", None, node, self._feedback_playing())
        except fb.Busy as e:
            store.visitors.release(client)              # the node's share, not this sender's doing: no wait of its own
            raise ApiError(429, str(e), e.wait)
        except OSError as e:
            store.visitors.release(client)
            raise ApiError(500, "could not save: %s" % (e.strerror or e))
        except Exception:
            store.visitors.release(client)
            raise
        self.log("nxlx-web: feedback received: %s (sender's role: visitor)" % body["face"])
        return {"sent": True}

    def feedback_open(self, body, device, client):
        """POST /api/feedback/open {"on": true | false} (the Owner's, never through support): the switch for feedback from
        people without a login. Off until the Owner switches it on; an import file cannot switch it on (boxcare.NEVER)."""
        on = body.get("on")
        if not isinstance(on, bool) or len(body) != 1:
            raise bad("send on: true or false")
        with self.settings.lock:
            old = self.settings.data.get("feedback_visitors")
            self.settings.data["feedback_visitors"] = {"on": on}
            try:
                self.settings.save()
            except OSError as e:
                if old is None:
                    self.settings.data.pop("feedback_visitors", None)
                else:
                    self.settings.data["feedback_visitors"] = old
                raise ApiError(500, "could not save: %s" % (e.strerror or e))
        self.log("nxlx-web: feedback without a login switched %s by device %s" % ("on" if on else "off", (device or {}).get("id")))
        return {"visitors": on}

    def _own_host(self, name):
        """Is `name` (a host name or address without brackets or port) this node's own: its host name, that name with .local, a
        name its certificate covers or one the owner allowed in NXLX_ALLOWED_HOSTS, or an address of one of its interfaces
        (not loopback, not the support tunnel's)? Loopback, 0.0.0.0, :: and every other name are not, so a sticker never
        points at the device that printed it."""
        if not name:
            return False
        try:
            ip = ipaddress.ip_address(name.split("%")[0])
        except ValueError:
            ip = None
        if ip is not None:
            if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
                ip = ip.ipv4_mapped
            if ip.is_loopback or ip.is_unspecified:
                return False
            own = set()
            try:
                for e in self._ip_json():
                    if e.get("ifname") in ("lo", "wg-nxlx"):
                        continue
                    for a in e.get("addr_info", []):
                        try:
                            own.add(ipaddress.ip_address(str(a.get("local")).split("%")[0]))
                        except ValueError:
                            pass
            except Exception:
                pass
            # (a certificate's addresses count only when they are one of these now: a certificate can outlive an address)
            for n in os.environ.get("NXLX_ALLOWED_HOSTS", "").split(","):
                try:
                    own.add(ipaddress.ip_address(n.strip()))        # an address the Owner allowed by hand
                except ValueError:
                    pass
            return ip in own
        short = socket.gethostname().split(".")[0].lower()
        names = {short, short + ".local"}
        names.update(n.strip().lower() for n in os.environ.get("NXLX_ALLOWED_HOSTS", "").split(",") if n.strip())
        info = getattr(self.https, "info", None) if self.https is not None else None
        names.update(str(n).lower() for n in ((info or {}).get("dns") or []))
        names.discard("localhost")
        return name in names

    def feedback_sticker(self, body, device, client):
        """GET /api/feedback/sticker (the Owner's): {"url", "svg", "on"}: the address of this node's feedback page and its QR
        code, to print. The address is the one the Owner opened the panel by (a name or an address of this node, never
        localhost), https when the panel was opened over it or the node's certificate names that host, else http. The code
        holds the address and nothing else: no token, no code, no way in. Made here, from the encoder in mctl/qr.py."""
        from . import qr as qr_mod
        host = getattr(self.request, "host", None)
        refuse = "Open the panel by the node's own address to print the sticker"
        if not isinstance(host, str) or not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]{1,100}", host):
            raise bad(refuse)
        try:
            name = (urlsplit("//" + host).hostname or "").lower()
        except ValueError:
            raise bad(refuse)
        if not self._own_host(name):
            raise bad(refuse)
        box = self.https
        origin = None
        if getattr(self.request, "secure", False):
            origin = "https://%s" % host
        elif box is not None:
            origin = box.trusted_origin(host)           # https only when the node's certificate names this host
        url = "%s/feedback" % (origin or "http://%s" % host)
        try:
            svg = qr_mod.svg(qr_mod.encode(url))
        except qr_mod.QrError:
            raise bad("the address is too long for a QR code")
        return {"url": url, "svg": svg, "on": self.visitors_on()}

    def events_tick(self):
        """About once a second (server.py, beside render_tick): what only shows in a file or a state is looked at here, the
        update result and the renderer's fall back at once, a projector that does not answer every ten seconds. Each is
        said once, when it is new."""
        log = self.events
        if log is None:
            return
        try:
            last = self._update_result()
            if last and last.get("state") in ("done", "failed") and log.update_seen(last.get("at")):
                ok = last["state"] == "done"
                what = "Going back" if last.get("action") == "rollback" else "Update"
                self.event("update", ("%s finished: %s" if ok else "%s failed: %s") % (what, last.get("message") or last["state"]), urgent=not ok)
            rep = self.renderer.report() if self.renderer is not None else None
            if rep and rep["drawing"] == "classic" and rep["why"] and self.renderer.saved()["use"] == "new":
                key = (rep["pid"], rep["why"])
                if key != self._ev_renderer:
                    self._ev_renderer = key
                    self.event("renderer", "The new renderer fell back to classic mpv: %s" % rep["why"])
                    self.stats.stop_if_on("the renderer fell back to classic mpv")
            now = time.monotonic()
            if now - self._ev_slow >= 10:
                self._ev_slow = now
                down = {r["id"]: r["name"] for r in self.projectors.health() if str(r.get("text", "")).startswith("No answer")}
                for pid, name in down.items():
                    if pid not in self._ev_down:
                        self.event("projector", "A projector did not answer.", who=name)
                self._ev_down = set(down)
        except Exception as e:
            self.log("nxlx-web: event watch: %s" % e)

    _ev_renderer, _ev_slow, _ev_down = None, 0.0, frozenset()

    def _sysd(self, message):
        if self.sysd is None:
            raise ApiError(503, "the system helper is not available on this node")
        try:
            reply = self.sysd.request(message)
        except OSError as e:
            raise ApiError(503, str(e))
        if not reply.get("ok"):
            raise ApiError(409, reply.get("error", "the system helper refused"))
        return reply

    def clock_status(self):
        try:
            return self._sysd({"cmd": "status"})
        except ApiError:
            return {"clock_from_network": None, "now": int(time.time())}

    # --- updates from the panel (D33) ---------------------------------------------------------
    UPDATE_NAME = re.compile(r"nxlx-([0-9]+\.[0-9]+\.[0-9]+)\.tar\.gz(\.sig|\.sha256)?")
    UPDATE_MAX = 300 * 1024 * 1024           # the same limit as nxlx-update
    UPDATE_SIDE_MAX = 64 * 1024              # a signature or a checksum file

    def _update_inbox(self):
        return os.path.join(os.path.dirname(self.settings.path), "update-inbox")

    def _update_result(self):
        path = paths.update_result()
        try:
            with open(path) as f:
                data = json.load(f)
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def _update_running(self):
        """True while an update reports progress (a stale "running" older than the units' time limit is not)."""
        last = self._update_result()
        at = last.get("at") if last else None
        if type(at) not in (int, float):         # the file is written by another program: text, a list or true is "no time"
            at = 0
        return bool(last and last.get("state") == "running" and time.time() - at < 35 * 60)

    def _read_only_root(self):
        """True while the read-only root (nxlx-rootfs) is on: an update would be written to RAM and lost at the next restart."""
        return rootfs.current_state() == "overlay"

    def update_status(self, body, device, client):
        """What is installed, what is waiting (on a USB drive or uploaded), and the last update's progress."""
        from . import __version__
        import glob
        usb = []
        for path in sorted(glob.glob(os.path.join(self.usb_root, "*", "nxlx-update", "nxlx-*.tar.gz"))):
            m = self.UPDATE_NAME.fullmatch(os.path.basename(path))
            if m and not m.group(2):
                usb.append({"drive": path.split(os.sep)[-3], "version": m.group(1), "signed": os.path.isfile(path + ".sig")})
        inbox = []
        try:
            for n in sorted(os.listdir(self._update_inbox())):
                m = self.UPDATE_NAME.fullmatch(n)
                if m and not m.group(2):
                    inbox.append({"version": m.group(1), "signed": os.path.isfile(os.path.join(self._update_inbox(), n + ".sig"))})
        except OSError:
            pass
        last = self._update_result()
        if last and last.get("state") == "done" and last.get("version") not in (None, __version__):
            last = None         # it says "updated to X", but X is not what runs now (a rollback from a terminal)
        ro = self._read_only_root()
        from . import kept
        return {"version": __version__, "usb": usb, "inbox": inbox, "last": last,
                "read_only_root": ro, "read_only_message": rootfs.UPDATE_REFUSAL if ro else "",
                "rollback": self._rollback_view(ro),
                "kept": kept.panel_view(paths.KEPT_STATUS)}       # the kept settings disk (J-050, D148): what this start did with it

    ROLLBACK_RO = ("The system disk is read-only (power-loss protection is on), so going back would be lost at the next restart. "
                   "Turn it off with: sudo nxlx-rootfs disable, restart, go back, then sudo nxlx-rootfs enable and restart.")

    def _updater(self):
        """The updater that reads this node's release folders (a test puts its own here)."""
        from . import update
        return update.Updater()

    def _rollback_view(self, read_only):
        """What the Updates card shows for a rollback: the release that runs, the one before it (version and the day it was put
        on the node), and `refusal`, plain words for why the button cannot be used now (None when it can)."""
        try:
            view = self._updater().rollback_view()
        except Exception as e:                  # a folder that cannot be read is a reason, never an error page
            view = {"current": None, "previous": None, "refusal": "the node's releases could not be read (%s)" % (getattr(e, "strerror", None) or e)}
        refusal = view["refusal"]
        if refusal:
            refusal = refusal[:1].upper() + refusal[1:] + "."
        elif read_only:
            refusal = self.ROLLBACK_RO
        elif self._update_running():
            refusal = "An update or a rollback is running; go back when it has finished."
        elif self._care_busy:
            refusal = "%s is running; go back when it has finished." % self._care_busy
        view["refusal"] = refusal
        return view

    def start_rollback(self, body, device, client):
        """{"version": "N.N.N", "confirm": "rollback"}: nxlx-sysd starts the fixed rollback unit as root (J-057), for exactly the previous
        release the Owner was shown. Nothing here runs as root. The refusals are the card's, in the same words, as a 409."""
        if body.get("confirm") != "rollback":
            raise bad('send {"confirm": "rollback"}')
        version = body.get("version")
        if not isinstance(version, str) or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", version):
            raise bad("version must look like 1.2.3")
        with self._import_lock:                  # asked and started in one step, as an update is
            view = self._rollback_view(self._read_only_root())
            if view["refusal"]:
                raise ApiError(409, view["refusal"])
            if not view["previous"] or view["previous"]["version"] != version:
                shown = view["previous"]["version"] if view["previous"] else "none"
                raise ApiError(409, "The release before this one is %s now, not %s. Look at the card again." % (shown, version))
            self._sysd({"cmd": "rollback", "version": version})
        role = policy.NAMES.get((device or {}).get("role"), "Owner")            # the role, never the device's name
        self.event("update", "A rollback to version %s was started by an %s." % (version, role), role, urgent=True)
        return {"started": "rollback", "version": version}

    def start_update(self, body, device, client):
        """{"source": "usb" | "inbox", "version": "N.N.N", "confirm": "update"}: nxlx-sysd starts a fixed update unit
        as root, for exactly the version the person confirmed."""
        if body.get("confirm") != "update":
            raise bad('send {"confirm": "update"}')
        source, version = body.get("source"), body.get("version")
        if source not in ("usb", "inbox"):
            raise bad("source must be usb or inbox")
        if not isinstance(version, str) or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", version):
            raise bad("version must look like 1.2.3")
        if self._read_only_root():
            raise ApiError(409, rootfs.UPDATE_REFUSAL)
        with self._import_lock:                  # checked and started in one step: an import or reset cannot begin between
            if self._care_busy:
                raise ApiError(409, "%s is running; update when it has finished" % self._care_busy)
            if self._update_running():
                raise ApiError(409, "an update is already running")
            self._sysd({"cmd": "update", "source": source, "version": version})
        return {"started": source, "version": version}

    def update_upload(self, name, length, read, check=None):
        """Store an update bundle, its signature or its checksum in the inbox (the panel cannot install anything:
        nxlx-update verifies the signature as root, on its own copy, when the update is started)."""
        m = self.UPDATE_NAME.fullmatch(name or "")
        if not m:
            raise bad("an update is named nxlx-N.N.N.tar.gz (with .sig and .sha256 beside it)")
        limit = self.UPDATE_SIDE_MAX if m.group(2) else self.UPDATE_MAX
        if not isinstance(length, int) or length <= 0:
            raise ApiError(411, "Content-Length required")
        if length > limit:
            raise ApiError(413, "too large for an update file")
        if self._read_only_root():              # before a byte is read: a 300 MB bundle would go into RAM
            raise ApiError(409, rootfs.UPDATE_REFUSAL)
        if self._update_running():
            raise ApiError(409, "an update is running; upload again when it has finished")
        inbox = self._update_inbox()
        try:
            os.makedirs(inbox, mode=0o750, exist_ok=True)
            if not m.group(2) and length * 5 + FREE_SPACE_RESERVE > shutil.disk_usage(inbox).free:
                raise ApiError(507, "not enough free space to unpack and install this update")
        except OSError as e:
            raise ApiError(500, "cannot use the update folder: %s" % (e.strerror or e))
        if not self._upload_lock.acquire(blocking=False):
            raise ApiError(409, "another upload is in progress")
        tmp = None
        try:
            for old in os.listdir(inbox):
                om = self.UPDATE_NAME.fullmatch(old)
                stale = old.startswith(".upload-") and time.time() - os.lstat(os.path.join(inbox, old)).st_mtime > 3600
                if stale or (om and not m.group(2) and om.group(1) != m.group(1)):
                    os.unlink(os.path.join(inbox, old))     # a new bundle replaces any other; crashed uploads go
            fd, tmp = tempfile.mkstemp(prefix=".upload-", dir=inbox)
            got, digest = 0, hashlib.sha256()
            with os.fdopen(fd, "wb") as out:
                while got < length:
                    if check:
                        check()
                    chunk = read(min(CHUNK, length - got))
                    if not chunk:
                        break
                    out.write(chunk)
                    digest.update(chunk)
                    got += len(chunk)
                out.flush()
                os.fsync(out.fileno())
            if got != length:
                raise ApiError(400, "upload was cut short")
            os.chmod(tmp, 0o640)
            os.replace(tmp, os.path.join(inbox, name))
            tmp = None
            return {"name": name, "size": length, "sha256": digest.hexdigest()}     # the sha256: for the support log (D84)
        except (TimeoutError, ConnectionError):
            raise ApiError(400, "upload interrupted")
        except OSError as e:
            raise ApiError(500, "could not store the file: %s" % (e.strerror or e))
        finally:
            if tmp:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
            self._upload_lock.release()

    def reboot(self, body, device, client):
        if body.get("confirm") != "reboot":
            raise bad('send {"confirm": "reboot"}')
        self._sysd({"cmd": "reboot"})
        return {"rebooting": True}

    def poweroff(self, body, device, client):
        if body.get("confirm") != "poweroff":
            raise bad('send {"confirm": "poweroff"}')
        self._sysd({"cmd": "poweroff"})
        return {"powering_off": True}

    def set_clock(self, body, device, client):
        """Set the box clock from the phone's (only while it is not set from the network)."""
        epoch = body.get("epoch")
        if isinstance(epoch, bool) or not isinstance(epoch, int):
            raise bad("epoch must be whole seconds since 1970")
        self._sysd({"cmd": "set_time", "epoch": epoch})
        return self.clock_status()

    def _mpv_version(self):
        if not hasattr(self, "_mpv_ver"):
            try:
                r = subprocess.run([getattr(self.player, "mpv_bin", "mpv"), "--version"], capture_output=True, text=True, timeout=10)
                self._mpv_ver = (r.stdout.splitlines() or [""])[0].split(" Copyright")[0].strip()
            except (OSError, subprocess.TimeoutExpired):
                self._mpv_ver = ""
        return self._mpv_ver

    def test_pattern(self, body, device, client):
        """Show colour bars (for lining up a projector), or stop them. They come from the player itself, no file.
        At the screen's own size (D90) they carry a grid and a border one pixel wide at the very edge, and the mode
        in words is drawn over them (Screen.tick keeps it there while they are on)."""
        on = body.get("on")
        if on == "toggle":                          # a controller's button (D75): off if the bars are on, else on
            on = not self.is_test_pattern(self._player_call(self.player.status).get("path"))
        if not isinstance(on, bool):
            raise bad("on must be true or false")
        if not on:
            self._stop_screen()
            self._stop_capture()
            self._stop_ndi()
            self.screen.pattern_words(False)
            return {"test_pattern": False}
        mark = self._level_mark()
        self._as_newest("another play", self.player.play, [self._pattern_url()], True, None, False, self.spawn)
        self._show_level(mark)
        self._started_playing()
        self.screen.pattern_words(True)
        return {"test_pattern": True}

    def _pattern_url(self):
        """The test pattern at the size the player draws at, or the old colour bars when that is not known."""
        try:
            size = self.player.osd_size()
        except Exception:
            size = None
        if size and all(isinstance(n, int) and not isinstance(n, bool) for n in size):
            try:
                return screenmode.pattern_url(size)
            except ValueError:
                pass
        return self.player.TEST_PATTERN

    def is_test_pattern(self, path):
        return isinstance(path, str) and (path == getattr(self.player, "TEST_PATTERN", None) or path.startswith(screenmode.PATTERN_PREFIX))

    # --- the screen's mode (D90) -------------------------------------------
    def _screen_call(self, fn, *args):
        try:
            out = fn(*args)
        except screenmode.ScreenError as e:
            raise ApiError(e.status, e.message)
        self.stats.stop_if_on("the screen's mode was changed and the player restarted")      # a new player has no overlay (D133)
        return out

    def get_screen(self, body, device, client):
        return self.screen.state()

    def set_screen(self, body, device, client):
        """{"mode": "auto" | "1920x1080@60.00"}: tried at once (the player restarts), and back by itself unless kept."""
        if set(body) != {"mode"}:
            raise bad("send mode: auto or one of the screen's modes")
        return self._screen_call(self.screen.choose, body["mode"])

    # --- sound reactivity (D96, mctl/sound.py, mctl/soundout.py) ----------------------------------------
    SOUND_PRIVACY = ("The node analyses levels only. No sound is stored, recorded or sent anywhere, ever: a block of 20 ms "
                     "lives in memory for that block and is gone.")
    SOUND_SLOW = ("On the classic renderer a shader's value changes by compiling the shader again, so it follows the sound "
                  "slowly: at most twice a second, smoothed. On the new renderer the value goes straight in, up to 20 times a second.")
    SOUND_BANDS = ("Before sending: the six band levels can carry the outline of speech in the room. They leave the node only "
                   "averaged over 200 ms, at most 5 times a second; the level and the beat up to 20 times a second.")
    SOUND_REMOTE = "a helper does not start listening to the room: switching the microphone on is done by the owner in the room (D96)"

    def _sound_levels_view(self, v, device, client):
        """What a device is given of one record (review M1 of #145): the bands only as the slow ones (the mean of 200
        ms, changed at most 5 times a second), and none at all through the support tunnel."""
        from . import soundout
        tunnel = bool(self.support.is_remote(client) or (device and device.get("remote")))
        return soundout.public(v, tunnel)

    def get_sound(self, body, device, client):
        """The page: what the Owner chose, the devices, the service's state, the meter, the shader mapping."""
        from . import sound as sound_mod, soundout
        cfg = self.sound.config()
        helper = self.sound.helper if self.sound.helper_at is not None and time.monotonic() - self.sound.helper_at < 3 else self.sound.status()
        devices = self.sound.devices()
        out = {"config": cfg, "devices": devices, "helper": helper, "levels": self._sound_levels_view(self.sound.levels(), device, client),
               "bands": [{"n": i + 1, "name": b[2], "low": b[0], "high": b[1]} for i, b in enumerate(sound_mod.BANDS)],
               "gain": {"min": sound_mod.GAIN_MIN, "max": sound_mod.GAIN_MAX}, "shader": self.sound.shader_inputs(),
               "map_state": dict(self.sound.map_state), "osc": self.sound.osc_status(), "privacy": self.SOUND_PRIVACY,
               "slow": self.SOUND_SLOW, "bands_warning": self.SOUND_BANDS, "remote": bool(device and device.get("remote")),
               "plugged": cfg["device"] == "" or cfg["device"] in {d["id"] for d in devices},
               "inputs": [{"id": k, "name": soundout.INPUT_NAMES[k], "allowed": k in cfg["allowed"], "bands": k in ("device", "osc")} for k in soundout.INPUTS],
               "channels": self.sound.device_channels(cfg), "feed_why": self.sound.feed_why, "meter_why": self.sound.meter_why or "",
               "in_stats": dict(self.sound.in_stats), "clock": self.sound.clock.status(), "link": self.sound.link.view()}
        if not (device and device.get("role") == "full"):
            out["config"] = dict(cfg, in_hosts=[])          # the addresses are the Owner's to see (as the render nodes' hosts)
        return out

    def sound_levels(self, body, device, client):
        """The meter alone, for a page that asks a few times a second."""
        return {"levels": self._sound_levels_view(self.sound.levels(), device, client)}

    def set_sound(self, body, device, client):
        """{"on"?, "device"?, "gain_db"?, "osc_state"?, "osc_render"?}: the Owner's. Through remote support (D84, D96) a
        session of the Owner's role may switch capture off and change the gain, never switch it on, choose the device
        while it is on, or switch sending on."""
        from . import soundout
        keys = {"on", "device", "gain_db", "osc_state", "osc_render", "allowed", "channel", "in_hosts"}
        if not isinstance(body, dict) or not body or set(body) - keys:
            raise bad("send on, device, gain_db, osc_state, osc_render, allowed, channel or in_hosts")
        remote = self._remote_owner(device, client, "changing sound reactivity")
        cfg = self.sound.config()
        new = dict(cfg)
        new.update(body)
        if "allowed" in body:
            if not isinstance(body["allowed"], list) or not body["allowed"]:
                raise bad("allow at least one source")
            if new["source"] not in body["allowed"]:          # the source in use was taken off the list: the first allowed
                new["source"] = next((s for s in soundout.INPUTS if s in body["allowed"]), new["source"])
        try:
            new = soundout.form(new)
        except soundout.SoundError as e:
            raise bad(str(e))
        if remote:
            if new["on"] and not cfg["on"]:
                raise ApiError(403, self.SOUND_REMOTE)
            if new["source"] == "device" != cfg["source"] and (cfg["on"] or new["on"]):
                raise ApiError(403, "%s; take the source in use off the list only when another one that is not the microphone is left" % self.SOUND_REMOTE)
            if new["device"] != cfg["device"] and (cfg["on"] or new["on"]):
                raise ApiError(403, "%s; the device is chosen while it is off" % self.SOUND_REMOTE)
            for key in ("osc_state", "osc_render"):
                if new[key] and not cfg[key]:
                    raise ApiError(403, "sending the sound's values to other machines is switched on by the owner in the room (D96)")
            if new["channel"] != cfg["channel"] and cfg["on"]:
                raise ApiError(403, "%s; another input of the device is chosen while it is off" % self.SOUND_REMOTE)
            if set(new["allowed"]) - set(cfg["allowed"]):
                raise ApiError(403, "a source is allowed by the owner in the room (D97); through remote support one may only be taken off the list")
            if set(new["in_hosts"]) - set(cfg["in_hosts"]):
                raise ApiError(403, "an address that may send levels in is added by the owner in the room (D97)")
        if "device" in body and new["device"] not in ("", cfg["device"]) and new["device"] not in {d["id"] for d in self.sound.devices()}:
            raise ApiError(409, "that capture device is not plugged in now; choose one from the list")
        if "channel" in body and new["channel"] != "mix" and new["channel"] > self.sound.device_channels(new):
            raise bad("this device has %d inputs" % self.sound.device_channels(new))
        try:
            self.sound.save(new)
        except OSError as e:
            raise ApiError(500, "the setting could not be saved: %s" % (e.strerror or e))
        said = ", ".join("%s %s" % (k, json.dumps(new[k])) for k in sorted(body))
        self.log("nxlx-web: sound reactivity changed by device %s (%s) from %s: %s" % ((device or {}).get("id"), (device or {}).get("role"), client, said[:200]))
        return self.get_sound({}, device, client)

    def set_sound_source(self, body, device, client):
        """{"source": "device" | "box" | "ndi" | "osc"}: the Owner and an Operator switch between the sources the Owner
        allowed (D97). It never switches listening on. Through remote support a switch to the capture device (a
        microphone) is refused; to the box's own sound, NDI or OSC in it is not listening to the room."""
        from . import soundout
        if not isinstance(body, dict) or set(body) != {"source"} or body["source"] not in soundout.INPUTS:
            raise bad("send {\"source\": one of %s}" % ", ".join(soundout.INPUTS))
        cfg = self.sound.config()
        src = body["source"]
        if src not in cfg["allowed"]:
            raise ApiError(403, "%s is not one of the sources the owner allowed" % soundout.INPUT_NAMES[src])
        remote = bool(self.support.is_remote(client) or (device and device.get("remote")))
        if remote and src == "device" and cfg["source"] != "device":
            raise ApiError(403, "%s; switching to the capture device is done in the room" % self.SOUND_REMOTE)
        if src != cfg["source"]:
            try:
                self.sound.save(dict(cfg, source=src))
            except OSError as e:
                raise ApiError(500, "the setting could not be saved: %s" % (e.strerror or e))
            self.log("nxlx-web: sound source set to %s by device %s (%s) from %s" % (src, (device or {}).get("id"), (device or {}).get("role"), client))
        return self.get_sound({}, device, client)

    def set_sound_map(self, body, device, client):
        """The shader mapping (the Operator's): {"on"?, "input"?, "source"?, "rest"?, "depth"?, "smooth"?}."""
        from . import soundout
        if not isinstance(body, dict) or not body:
            raise bad("send on, input, source, rest, depth or smooth")
        cfg = self.sound.config()
        m = dict(cfg["map"])
        m.update(body)
        try:
            cfg["map"] = soundout.map_form(m)
        except soundout.SoundError as e:
            raise bad(str(e))
        try:
            self.sound.save(cfg)
        except OSError as e:
            raise ApiError(500, "the setting could not be saved: %s" % (e.strerror or e))
        return self.get_sound({}, device, client)

    # --- the box clock (D116, mctl/clock.py) -------------------------------------------------------------
    CLOCK_REMOTE = "the node clock is set in the room: a helper through remote support may look at it and not change it (D116)"

    def _clock_change(self, device, client):
        if self.support.is_remote(client) or (isinstance(device, dict) and device.get("remote")):
            raise ApiError(403, self.CLOCK_REMOTE)

    def get_tempo(self, body, device, client):
        self.sound.link.hear()
        return {"clock": self.sound.clock.status(), "link": self.sound.link.view()}

    LINK_REMOTE = "Ableton Link joins the room's network, so it is switched on by the owner in the room; through remote support it can be switched off, never on (D117)"

    def set_link(self, body, device, client):
        """{"on": true or false}: the Owner's switch for following an Ableton Link session (D117). Off by default. Through
        remote support (D84) a session of the Owner's role may switch it off, never on."""
        from . import link as link_mod
        if not isinstance(body, dict) or set(body) != {"on"}:
            raise bad("send on: true or false")
        remote = self._remote_owner(device, client, "changing Ableton Link")
        try:
            new = link_mod.form({"on": body["on"]})
        except link_mod.LinkError as e:
            raise bad(str(e))
        if remote and new["on"] and not self.sound.link.config()["on"]:
            raise ApiError(403, self.LINK_REMOTE)
        try:
            self.sound.link.save(new)
        except OSError as e:
            raise ApiError(500, "the setting could not be saved: %s" % (e.strerror or e))
        self.log("nxlx-web: Ableton Link switched %s by device %s (%s) from %s" % ("on" if new["on"] else "off", (device or {}).get("id"), (device or {}).get("role"), client))
        return self.get_tempo({}, device, client)

    def clock_tap(self, body, device, client):
        """One tap: the phase at once, and from the second tap the average tempo. From a pad, an OSC button or a DMX channel too."""
        from . import clock as clock_mod
        self._clock_change(device, client)
        try:
            tap = self.sound.clock.tap()
        except clock_mod.ClockError as e:
            raise ApiError(409, str(e))
        return {"tap": tap, "clock": self.sound.clock.status()}

    def set_tempo(self, body, device, client):
        """Exactly one of {"bpm": 30 to 300}, {"nudge": -0.5 to 0.5 beats} or {"clear": true}."""
        from . import clock as clock_mod
        self._clock_change(device, client)
        if not isinstance(body, dict) or len(body) != 1 or next(iter(body)) not in ("bpm", "nudge", "clear"):
            raise bad('send one of {"bpm": 30 to 300}, {"nudge": a step in beats} or {"clear": true}')
        key, value = next(iter(body.items()))
        c = self.sound.clock
        try:
            if key == "bpm":
                c.set_bpm(value)
            elif key == "nudge":
                c.nudge(value)
            elif value is True:
                c.clear()
            else:
                raise bad('clear is {"clear": true}')
        except clock_mod.ClockError as e:
            raise bad(str(e))
        what = "cleared" if key == "clear" else "%s %s" % (key, value)
        self.log("nxlx-web: box clock %s by device %s (%s) from %s" % (what, (device or {}).get("id"), (device or {}).get("role"), client))
        return {"clock": c.status()}

    def sound_tick(self):
        """About once a second, beside ndi_tick (server.py)."""
        self.sound.tick()

    # --- the renderer (D95) --------------------------------------------------
    def _renderer_call(self, fn, *args):
        from .renderer import RendererError
        try:
            out = fn(*args)
        except RendererError as e:
            raise ApiError(e.status, e.message)
        self.stats.stop_if_on("the renderer was changed and the player restarted")             # D133
        return out

    # --- show stats on output (D133, mctl/statsoverlay.py) --------------------------------------------------------
    def get_stats_overlay(self, body, device, client):
        return self.stats.state()

    def set_stats_overlay(self, body, device, client):
        """{"on": true | false, "corner": "tl" | "tr" | "bl" | "br", "minutes": 1 to 240}. THE ONLY PLACE THE OVERLAY IS TURNED ON:
        not a setting, a preset, a scene, an import, the schedule, MIDI, OSC, DMX or the Room. Off by default, in memory only."""
        if not isinstance(body, dict) or not isinstance(body.get("on"), bool) or not set(body) <= {"on", "corner", "minutes"}:
            raise bad("send on (true or false) and, if you like, corner (tl, tr, bl or br) and minutes (1 to 240)")
        from . import statsoverlay
        who = (device or {}).get("name")
        try:
            if body["on"]:
                return self.stats.turn_on(body.get("corner"), body.get("minutes"), who=who)
            self.stats.turn_off(who=who)
            return self.stats.state()
        except statsoverlay.StatsError as e:
            raise ApiError(e.status, e.message)

    def get_renderer(self, body, device, client):
        return self.renderer.state()

    def set_renderer(self, body, device, client):
        """{"use": "classic" | "new", "detail": "auto" | 540 | 720 | "output", "sources": "auto" | 1 to the board's cap,
        "final": "auto" | "full" | 720}: saved, and the player restarts for a change. Leaving detail, sources or final
        out keeps them as they are."""
        if "use" not in body or not set(body) <= {"use", "detail", "sources", "final"}:
            raise bad("send use (classic or new) and, if you like, detail, sources and final")
        return self._renderer_call(self.renderer.choose, body["use"], body.get("detail"), body.get("sources"), body.get("final"))

    # --- the output (D128): which connector the picture goes to, and the AV (composite) output ---------------------------
    AV_COSTS_HDMI_OFF = ("Turning the AV output on switches the HDMI outputs off on this model until it is turned off again "
                         "(the Raspberry Pi documentation: composite output is only available with enable_tvout=1, which also disables "
                         "HDMI output). Without a screen on the AV connector there is then no picture; this panel still works over the network "
                         "and turns AV off again.")
    AV_COSTS_PI5 = "A Raspberry Pi 5 has the composite signal on a pad (J7) next to the HDMI socket, not on a socket: a lead has to be soldered to it."
    AV_COSTS_KEEPS_HDMI = ("HDMI stays on. The AV connector is the 3.5 mm jack, which also carries analogue sound. With AV on, the kernel "
                           "always reports the AV output as connected, so a node started with the HDMI projector off stays on AV until it is restarted.")
    AV_RESTART = "A restart of the node is needed to turn it on or off: the boot files are read at start."

    def _av_state(self):
        """The AV output as the Output page needs it: what the boot files say, what the kernel lists now, and what it costs."""
        from . import bootcfg
        kind = self.board["kind"]
        st = bootcfg.state()
        listed = any(hardware.connector_kind(c["connector"]) == "composite" for c in hardware.outputs())
        why = ""
        if not hardware.av_capable(kind):
            why = "this node is not a Raspberry Pi, so it has no AV output"
        elif not st["found"]:
            why = "the boot configuration (config.txt) was not found on this node"
        elif not st["kms"]:
            why = "config.txt has no vc4-kms-v3d line this node knows (vc4-kms-v3d, -pi4 or -pi5), so the AV output cannot be switched here"
        enabled = bool(st["composite"])
        changed_now = getattr(self, "_av_boot", None) not in (None, "") and self._av_boot == screenmode.boot_id()
        costs = []
        if not why:
            costs = [self.AV_COSTS_HDMI_OFF if kind in ("pi4", "pi5") else self.AV_COSTS_KEEPS_HDMI, self.AV_RESTART]
            if kind == "pi5":
                costs.append(self.AV_COSTS_PI5)
        return {"supported": not why, "why": why, "enabled": enabled, "active": listed, "restart_needed": enabled != listed or changed_now,
                "norm": st["norm"] or bootcfg.DEFAULT_NORM, "norms": list(bootcfg.NORMS), "default_norm": bootcfg.DEFAULT_NORM,
                "hdmi_off": bool(kind in ("pi4", "pi5") and not why), "costs": costs, "helper": self.sysd is not None}

    def get_output(self, body, device, client):
        """The Output page: {"saved", "using", "why", "note", "outputs": [{connector, label, kind, connected, modes, card, saved, using}],
        "av": {supported, why, enabled, active, restart_needed, norm, norms, default_norm, hdmi_off, costs, helper}}."""
        out = self.screen.outputs()
        out["av"] = self._av_state()
        return out

    def choose_output(self, body, device, client):
        """{"output": "auto" | "HDMI-A-2" | ...}: saved, and the player restarts to use it."""
        if set(body) != {"output"}:
            raise bad("send output: auto or the name of one of this node's outputs")
        self._screen_call(self.screen.set_output, body["output"])
        return self.get_output({}, device, client)

    def choose_av(self, body, device, client):
        """{"enable": true | false, "norm"?: "NTSC" | "PAL" | ..., "confirm": "av"}: the boot files are changed (with backups) by the
        system helper, and a restart of the node applies it. Never through the support tunnel."""
        from . import bootcfg
        if not set(body) <= {"enable", "norm", "confirm"} or not isinstance(body.get("enable"), bool):
            raise bad("send enable (true or false), norm for on, and confirm: av")
        if body.get("confirm") != "av":
            raise bad("this changes the node's boot files; send confirm: av once you have read what it costs")
        norm = body.get("norm")
        if norm is not None and (not isinstance(norm, str) or norm not in bootcfg.NORMS):
            raise bad("norm must be one of %s" % ", ".join(bootcfg.NORMS))
        state = self._av_state()
        if not state["supported"]:
            raise ApiError(409, state["why"])
        reply = self._sysd({"cmd": "av_output", "enable": body["enable"], "norm": norm or (state["norm"] if state["enabled"] else bootcfg.DEFAULT_NORM)})
        if reply.get("changed"):
            self._av_boot = screenmode.boot_id()
        out = self.get_output({}, device, client)
        out.update(changed=bool(reply.get("changed")), backups=list(reply.get("backups") or []))
        out["note"] = ("The AV output is %s in the boot files. %s" % ("on" if body["enable"] else "off", self.AV_RESTART)) if reply.get("changed") \
            else "Nothing needed changing in the boot files."
        return out

    def confirm_screen(self, body, device, client):
        return self._screen_call(self.screen.confirm)

    def revert_screen(self, body, device, client):
        return self._screen_call(self.screen.revert)

    def set_mix(self, body, device, client):
        # one of the two may be left out (OSC sets them one at a time, D75): the other stays as it is
        if "transition" not in body and "duration" not in body:
            raise bad("send transition, duration or both")
        now = self._mix_settings()
        mode, duration = body.get("transition", now["transition"]), body.get("duration", now["duration"])
        if mode not in transitions_mod.NAMES:
            raise bad("transition must be one of " + ", ".join(transitions_mod.NAMES))
        if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not 0.1 <= duration <= 10:
            raise bad("duration must be 0.1 to 10 seconds")
        with self.settings.lock:
            self.settings.data["mix"] = transitions_mod.stored(mode, duration)
            self.settings.save()
        self.transitions.chosen_again()         # a box that gave up on crossfades tries again when somebody chooses
        return self._mix_settings()

    def stop_player(self, body, device, client):
        # The systemd unit (Restart=always) brings the player straight back.
        quit_player = getattr(self.player, "quit", None)        # Player.quit: what was loaded goes with the process
        try:
            self._as_newest("the player's restart", quit_player or (lambda: self.player.ipc.request("quit")))
        finally:
            # also when the player did not answer (it may have gone all the same, and Player.quit has put the pipe
            # down as not playing before it asked): a helper must never be left writing into a pipe nobody reads
            self._stop_capture()
            self._stop_ndi()
        return {"ok": True}

    def get_modules(self, body, device, client):
        return {"modules": self.registry.list()}

    def set_module(self, module_id, body, device, client):
        if not _MODULE_ID.match(module_id):
            raise ApiError(404, "unknown module")
        from . import support as support_mod
        if (module_id in support_mod.REMOTE_NO_MODULE_ON and body.get("enabled") is not False
                and ((isinstance(device, dict) and device.get("remote")) or self.support.is_remote(client))):
            # D84 meeting D85: a support session never switches these on (off is allowed)
            self.support.refused(device, "switching on a module", detail=module_id)
            raise ApiError(403, "this feature is not switched on through remote support; ask someone at the studio")
        try:
            self.registry.set_enabled(module_id, body.get("enabled"))
        except ModuleError as e:
            raise ApiError(409, str(e))
        if module_id == "mapper":          # switching it off takes the mapping off the screen
            self.mapper.apply()
        if module_id == "shaders" and not self.registry.enabled("shaders"):     # off: the rotation ends, the shader goes
            self.vibes.stop()
            self.shaders.off()
            self.effects.off("the module was switched off")
        if module_id == "wall":            # starts or stops following or leading, and the wall crop
            self.sync.apply()
        if module_id == "projector":       # starts or stops the background status checks
            self.projectors.apply()
        if module_id == "inputs-ndi" and self.ndi is not None:     # the helper looks for sources only while this is on
            if not self.registry.enabled("inputs-ndi"):
                # Off under a source on the screen: the helper lets go whatever the player plays, so the screen is
                # cleared first (the pipe's last frame must not stay up), then the note and the speed hold go, and
                # the page is told why the source ended (review of 2026-10-11, M2: _stop_ndi alone left a source
                # alone exactly when its pipe played, and the screen went black without a word).
                from . import ndi as ndi_mod
                if self.ndi.current and self._pipe_plays(self.ndi.fifo):
                    try:
                        self._stop_screen()
                    except ApiError:
                        pass
                if self.ndi.stop(reason=ndi_mod.SWITCHED_OFF):
                    self.log("NDI: %s was taken off the screen: the NDI input was switched off" % (self.ndi.ended or {}).get("name", "a source"))
                self._hold_speed(False)
            self.ndi.sync()
        if module_id == "ndi-discovery":       # the server listens only while this is on (D85)
            self.log("nxlx-web: the NDI discovery server was switched %s by device %s (from %s)"
                     % ("on" if self.registry.enabled("ndi-discovery") else "off", (device or {}).get("id"), client))
            if self.ndisc is not None:
                self.ndisc.sync()
            if self.ndi is not None:
                self.ndi.sync()                # this box's own input may be set to use it
        if module_id == "room" and not self.registry.enabled("room"):     # off: what a scene had not sent yet is dropped
            self.room.stop()
        for mid, manager in (("control-dmx", self.dmx), ("control-midi", self.midi)):
            if module_id == mid and manager is not None:   # switching the module off stops the receiver
                try:
                    manager.apply()
                except Exception as e:
                    print("nxlx-web: %s: %s" % (mid, e))
        return {"modules": self.registry.list()}

    def _looks(self):
        """Every look on the box for the Look page. "look" is what a preview is drawn from: the theme's colours and
        the design tokens in force, all of them values the validator passed."""
        return [{"id": k, "name": v["name"], "source": v["source"], "style": themes_mod.style_of(v), "areas": bool(v.get("areas")),
                 "look": {"tokens": dict(v["tokens"]), "areas": dict(v.get("areas") or {}), "states": dict(v.get("states") or {}),
                          "design": themes_mod.design_of(v) if themes_mod.style_of(v) == "signal" else None}}
                for k, v in list(self.themes.items())]

    def get_theme(self, body, device, client):
        """The look in use and the looks there are. Every paired device needs the names and styles (the panel puts
        the style on the page); what the Look page alone needs (each look's tokens for its picture, the theme files
        that could not be used, an accent that was dropped) goes to full access only."""
        t = self.settings.data["theme"]
        looks = self._looks()
        if not policy.is_operator(device):          # an Operator chooses the look (D80), so he gets the Look page's details
            for look in looks:
                del look["look"]
            return {"theme": t, "available": looks}
        _theme, _accent, dropped = self._stored_look()
        return {"theme": t, "available": looks, "max_added": themes_mod.MAX_ADDED,
                "skipped": [dict(k) for k in self.theme_store.skipped], "accent_dropped": dropped}

    def _theme_free(self):
        """Not while a settings import or a factory reset runs: a theme added behind a reset's back would outlive it."""
        if self._care_busy:
            raise ApiError(409, "%s is running; try again when it has finished" % self._care_busy)

    def _remote_owner(self, device, client, what):
        """D84. A request that came through the support tunnel passes here only as a support login of the Owner's
        role. The gate has checked the role already; this holds even if a route's row changes, and it refuses a
        request from the tunnel's address that is not a support login at all."""
        tunnel = self.support.is_remote(client)             # true only while a session is open
        login = isinstance(device, dict) and bool(device.get("remote"))
        if tunnel or login:
            # a support login counts only through the tunnel of a session that is open now: one that outlived its
            # session, or is used from the studio's network, is no login at all
            if not (tunnel and login and device.get("role") == "full"):
                raise ApiError(403, "%s through remote support needs an open session with the owner's role" % what)
            return True
        return False

    def add_theme(self, body, device, client):
        """{"file": "<the text of a theme file>"}: check it and keep it as one of the owner's themes. The text is
        parsed here, strictly (the request's own JSON would let a key appear twice)."""
        self._remote_owner(device, client, "adding a theme")
        text = body.get("file")
        if not isinstance(text, str):
            raise bad('send {"file": "<the text of the theme file>"}')
        if len(text) > themes_mod.MAX_FILE:
            raise ApiError(413, "the file is too large for a theme (at most %d KB)" % (themes_mod.MAX_FILE // 1024))
        try:
            theme = themes_mod.checked(text)
        except ThemeError as e:
            raise ApiError(422, "This theme cannot be used: %s" % e)
        with self._import_lock:                 # the lock an import and a reset raise their flag under: before it or refused
            self._theme_free()
            try:
                replaced = self.theme_store.add(theme, self.themes)
            except ThemeError as e:
                raise ApiError(getattr(e, "status", 500), str(e))
        print("nxlx-web: theme %s %s by %s" % (theme["id"], "replaced" if replaced else "added", device["name"]), flush=True)
        self.support.note(device, "replaced a theme" if replaced else "added a theme", detail=theme["id"])
        return {"added": theme["id"], "name": theme["name"], "replaced": replaced, "warnings": themes_mod.warnings(theme),
                "available": self._looks(), "skipped": [dict(k) for k in self.theme_store.skipped]}

    def remove_theme(self, body, device, client):
        """{"id": ...}: take one of the owner's themes off the box. If it is the look in use, the box goes back to
        the look it came with first, so no page is ever served with a theme that is gone."""
        self._remote_owner(device, client, "removing a theme")
        tid = body.get("id")
        theme = self.themes.get(tid) if isinstance(tid, str) else None
        if theme is None:
            raise ApiError(404, "there is no such theme")
        if theme.get("source") != "addon":
            raise ApiError(409, "%s comes with the node and cannot be removed" % theme["name"])
        # The file goes first. From then on a setting that still names the theme is drawn as the look the box came
        # with (_stored_look), so whatever fails after this, the look and the list of themes agree; if the file
        # cannot be removed, nothing has changed.
        with self._import_lock:
            self._theme_free()
            try:
                self.theme_store.remove(tid, self.themes)
            except ThemeError as e:
                raise ApiError(getattr(e, "status", 500), str(e))
        with self.settings.lock:
            stored = self.settings.data.get("theme")
            if isinstance(stored, dict) and stored.get("name") == tid:
                self.settings.data["theme"] = {"name": themes_mod.FALLBACK, "accent": None}
                try:
                    self.settings.save()
                except OSError as e:
                    print("nxlx-web: theme %s removed; the settings could not be saved: %s" % (tid, e.strerror or e), flush=True)
        print("nxlx-web: theme %s removed by %s" % (tid, device["name"]), flush=True)
        self.support.note(device, "removed a theme", detail=tid)
        return {"removed": tid, "theme": self.settings.data["theme"], "available": self._looks(),
                "skipped": [dict(k) for k in self.theme_store.skipped]}

    def export_theme(self, body, device, client):
        """{"id": ...} (or nothing: the look in use): that theme as a file to keep, change and add again. A look
        that comes with the box is given an id and a name of its own ("my-signal"), because its own id is never
        accepted back; a Signal theme is written with every design token, so each one is there to change."""
        tid = body.get("id")
        now, accent, dropped = self._stored_look()
        if tid is None:
            theme = now
        else:
            theme = self.themes.get(tid) if isinstance(tid, str) else None
            if theme is None:
                raise ApiError(404, "there is no such theme")
            if theme is not now:
                accent, dropped = None, ""
        out = copy.deepcopy(themes_mod.clean(theme))
        if theme.get("source") != "addon":
            out["id"], out["name"] = ("my-" + out["id"])[:41], ("My " + out["name"])[:40]
        if themes_mod.style_of(theme) == "signal":
            out["design"] = themes_mod.design_of(theme)
        note = "The accent kept in the settings cannot be read on this look, so the file has the look's own accent." if dropped else ""
        if isinstance(accent, str) and not out.get("areas"):          # one that passed accent_problems: the file with it is a good theme
            out["tokens"] = dict(out["tokens"], ac=accent.lower(), on=themes_mod.text_on(accent))
        return {"name": "nxlx-theme-%s.json" % out["id"], "file": out, "note": note}

    def set_theme(self, body, device, client):
        name, accent = body.get("name"), body.get("accent")
        if not isinstance(name, str) or name not in self.themes:
            raise bad("unknown theme")
        try:
            themes_mod.css(self.themes[name], accent)
        except ThemeError as e:
            raise bad(str(e))
        faint = themes_mod.accent_problems(self.themes[name], accent)        # an accent is held to what a theme is held to
        if faint:
            raise bad("This accent cannot be used with %s: %s" % (self.themes[name]["name"], "; ".join(faint)))
        with self.settings.lock:
            self.settings.data["theme"] = {"name": name, "accent": accent}
            self.settings.save()
        return {"theme": self.settings.data["theme"]}

    def theme_style(self):
        """The style of the chosen theme: always one of themes.STYLES, "default" for anything unknown."""
        return themes_mod.style_of(self._stored_look()[0])

    def _stored_theme(self):
        """(theme, accent) for what the settings hold. Both the page and /theme.css are served before anyone has
        paired, so a settings file that was damaged (the theme not an object, its name not a text, a theme that is
        gone) must give the theme the box comes with, never an error."""
        t = self.settings.data.get("theme") if isinstance(self.settings.data, dict) else None
        name = t.get("name") if isinstance(t, dict) else None
        theme = self.themes.get(name) if isinstance(name, str) else None
        if theme is None:
            return self.themes[themes_mod.FALLBACK], None
        return theme, t.get("accent")

    def _stored_look(self):
        """(theme, accent, why the stored accent was dropped or "") as the box draws it. An accent kept in the
        settings that is not a colour, or that cannot be read on the theme (one saved before accents were held to
        the contrast rule, or by hand), is not used: the theme's own accent is, and the Look page says so."""
        theme, accent = self._stored_theme()
        if accent is None or theme.get("areas"):
            return theme, None, ""
        problems = themes_mod.accent_problems(theme, accent)
        if problems:
            return theme, None, "The accent kept in the settings is not used, and %s has its own: %s" % (theme["name"], "; ".join(problems))
        return theme, accent, ""

    def theme_css(self):
        theme, accent, _dropped = self._stored_look()
        return themes_mod.css(theme, accent)

    def theme_in_use(self):
        """The look in use as its theme file has it, for the manifest and the page's head (mctl/webapp.py). Like
        /theme.css it is asked for before anyone has paired, and never fails."""
        return self._stored_look()[0]

    def devices(self, body, device, client):
        devices = self.auth.list_devices()
        if not Auth.allows(device, "full"):         # an Operator sees the guests and the operators, whom he may remove; never an owner
            devices = [d for d in devices if d["role"] != "full"]
        return {"devices": devices}

    def _still_paired(self, device):
        """False when the device this request came from is gone: a factory reset (or a revoke) ran while the request
        was on its way, after its token was checked. What it made in the meantime is taken back."""
        if not device:
            return False
        if device.get("remote"):
            return self.support.session is not None
        return any(d["id"] == device.get("id") for d in self.settings.data["devices"])

    def invite(self, body, device, client):
        """A link for a new device. An Owner: a guest or an Operator. An Operator: a guest only (D80)."""
        if not Auth.allows(device, "full") and body.get("role") != "view":
            raise ApiError(403, "an operator can make a guest link only (owner access needed)")
        try:
            token, dev = self.auth.invite(str(body.get("name", "guest"))[:40], body.get("role"))
        except auth_mod.TooManyDevices as e:
            raise ApiError(409, str(e))
        except AuthError as e:
            raise bad(str(e))
        if not self._still_paired(device):
            self.auth.revoke(dev["id"])
            raise ApiError(401, "this device is no longer paired")
        out = {"device": dev, "token": token, "note": "Share this token once; it is not shown again."}
        origin = body.get("origin")
        if isinstance(origin, str) and re.fullmatch(r"https?://[A-Za-z0-9.\-:\[\]]{1,100}", origin):
            from . import qr as qr_mod
            out["qr_svg"] = qr_mod.svg(qr_mod.encode("%s/#token=%s" % (origin, token)))
        return out

    def revoke(self, body, device, client):
        """Remove a paired device. An Operator: a guest or another Operator, never himself and never an Owner (D80,
        the owner on 2026-10-10: "Operators can remove other operators just not themselves or owners"). Only a device
        in the list can be named: a controller, a support session and the box's own callers are not in it."""
        did = body.get("id")
        if not isinstance(did, str):
            raise ApiError(404, "no such device")
        remote = self._remote_owner(device, client, "removing a device")
        target = None
        if remote or not Auth.allows(device, "full"):
            # An Operator, and a support session of the Owner's role (D84): a Guest's or an Operator's device only.
            # Only a device in the list can be named, so never a support login (his own or another), a controller
            # or one of the box's own callers; and never an Owner's device, which would lock the owner out.
            target = next((d for d in self.auth.list_devices() if d["id"] == did), None)
            if target is None:
                raise ApiError(404, "no such device")
            if target["role"] == "full":
                if remote:
                    self.support.refused(device, "removing an owner's device")
                raise ApiError(403, "an owner's device is never removed through remote support; ask someone at the studio" if remote
                               else "an operator cannot remove an owner (owner access needed)")
            if did == device.get("id"):
                raise ApiError(403, "an operator cannot remove himself here; use Log out, or ask the owner")
            if not remote:
                self.log("nxlx-web: %s device %s removed by operator device %s (from %s)"
                         % (policy.NAMES[target["role"]].lower(), did, device.get("id"), client))
        if not self._still_paired(device):          # a reset or a removal ran while this was on its way: it removes nobody
            raise ApiError(401, "this device is no longer paired")
        if not self.auth.revoke(did):
            raise ApiError(404, "no such device")
        if remote:
            self.support.note(device, "removed the %s device %s (%s)" % (policy.NAMES[target["role"]].lower(), did, target.get("name", "")), always=True)
        return {"ok": True}

    def unlock_pairing(self, body, device, client):
        """Lift a guessing lockout without changing the PIN, so waiting guests can join with their codes."""
        self.auth.clear_lockout()
        return {"ok": True}

    def rotate_pin(self, body, device, client):
        pin = self.auth.rotate_pin()
        if self.on_pin:
            self.on_pin(pin)
        return {"ok": True, "pin": pin}

    def show_pin(self, body, device, client):
        """The owner PIN for the full-access device that asks (D77). A POST, so it needs the request header like
        every change and is never cached or in an address. Never for a support login, whatever its role (also in
        support.REMOTE_DENY), never for a device removed meanwhile, at most auth.PIN_SHOWS times in a while, and
        each answer leaves one journal line naming the device and never the PIN. {"known": false} when this run of
        the panel has only the PIN's hash (it was started without making a new one); New PIN then makes one."""
        if device.get("remote"):
            raise ApiError(403, "the PIN is never shown through remote support")
        if not self._still_paired(device):
            raise ApiError(401, "this device is no longer paired")
        try:
            pin = self.auth.show_pin(device["id"])
        except AuthError as e:
            raise ApiError(429, str(e), e.retry_after)
        self.log("nxlx-web: owner PIN %s device %s (%s) from %s"
                 % ("shown to" if pin else "asked for by", device["id"], device["name"], client)
                 + ("" if pin else "; not known to this run of the panel"))
        return {"known": pin is not None, "pin": pin}

    # --- recovery codes and the stick (D81): full access, never through remote support (REMOTE_DENY_PREFIX) ----
    def _owner_here(self, device):
        if device.get("remote"):
            raise ApiError(403, "recovery is never handled through remote support")
        if not self._still_paired(device):
            raise ApiError(401, "this device is no longer paired")

    def get_recovery(self, body, device, client):
        """How many codes are left, when the set was made, the stick switch, the stick's state and the last events.
        Never a code, a hash or the PIN."""
        self._owner_here(device)
        out = self.auth.recovery_status()
        out["stick"] = self.recovery.status() if self.recovery is not None else None
        return out

    def make_recovery(self, body, device, client):
        """A new set of codes, in the place of any old one; the codes in clear in this answer and nowhere else."""
        self._owner_here(device)
        codes = self.auth.make_recovery_codes(by=device["name"])
        self.log("nxlx-web: %d recovery codes made by device %s (%s) from %s" % (len(codes), device["id"], device["name"], client))
        return {"codes": codes, "made": self.auth.recovery_status()["codes"]}

    def cancel_recovery(self, body, device, client):
        self._owner_here(device)
        had = self.auth.cancel_recovery_codes()
        if had:
            self.log("nxlx-web: recovery codes cancelled by device %s (%s) from %s" % (device["id"], device["name"], client))
        return {"ok": True, "had": had}

    def set_recovery_usb(self, body, device, client):
        """{"on": true | false}: the stick way. Off ends a PIN that is on the screen for a stick at the next tick."""
        self._owner_here(device)
        on = body.get("on")
        if not isinstance(on, bool):
            raise bad("on must be true or false")
        self.auth.set_usb(on)
        self.log("nxlx-web: the recovery stick way was switched %s by device %s (%s) from %s" % ("on" if on else "off", device["id"], device["name"], client))
        if not on and self.recovery is not None:
            self.recovery.poll()
        return {"usb": on}

    def logout(self, body, device, client):
        """Log this device out (D77): its token is removed from the box, and the server clears the cookie (server.py
        does that for every 200 from here). Any role; a token that is already dead (removed by the owner, a second
        press) gets the same answer, so the client ends up logged out either way. A support login forgets its own
        token only (support.logout). The last full-access device may log out: the PIN screen then returns on the
        box's display when nothing plays (pinscreen.auto_wanted), and sudo nxlx-pin prints the PIN."""
        if device is None:
            return {"ok": True, "ended": False}
        if device.get("remote"):
            self.support.logout(device)
        else:
            self.auth.revoke(device["id"])
            self.log("nxlx-web: device %s (%s, %s) logged out from %s" % (device["id"], device["name"], device["role"], client))
        return {"ok": True, "ended": True}

    def get_osc(self, body, device, client):
        """Every paired device: whether OSC listens, and which layers are on. A full-access device also gets the list
        of devices that may send and the senders seen lately. The key is in neither (osc_key)."""
        if self.osc is None:
            raise ApiError(404, "OSC is not available")
        full = Auth.allows(device, "full")
        out = self.osc.status(full=full, studio=full)      # D84: a support session of the Owner's role reads the targets too
        if full:
            out["graphics_text"] = self.gfx.controllers_may_push()      # D129: the Owner's switch "Controllers may push text"
        if not Auth.allows(device, "live"):         # D83: a Guest is not told that OSC is open (the review of #124)
            out.pop("open", None)
            out.pop("open_text", None)
        return out

    def osc_messages(self, body, device, client):
        """Full access: the last messages (in memory only), newest first."""
        if self.osc is None:
            raise ApiError(404, "OSC is not available")
        return {"messages": self.osc.watch.messages()}

    def osc_key(self, body, device, client):
        """Full access, never through the support tunnel: {} shows the key, {"new": true} makes a new one (the old
        one stops working at once). It has its own route so that it is never part of what the page asks for by itself.
        Like the owner PIN (show_pin, D77): never for a support login or a device removed meanwhile, at most
        auth.PIN_SHOWS times in a while per device, and one journal line each time that names the device and never
        the key."""
        if self.osc is None:
            raise ApiError(404, "OSC is not available")
        fresh = body.get("new", False)
        if not isinstance(fresh, bool):
            raise bad("new must be true or false")
        # D84: a support session of the Owner's role may show and renew the key. He then knows it: the session's log
        # says so, and the Remote support page tells the owner to make a new one once the session is over.
        remote = self._remote_owner(device, client, "the OSC key")
        if not self._still_paired(device):
            raise ApiError(401, "this device is no longer paired")
        with self.osc.lock:
            t = time.monotonic() if self.osc_clock is None else self.osc_clock()
            shows = [x for x in self._osc_key_shows.get(device["id"], []) if t - x < auth_mod.PIN_SHOW_WINDOW]
            if len(shows) >= auth_mod.PIN_SHOWS:
                raise ApiError(429, "the key was shown %d times in the last %d minutes; wait a little"
                               % (auth_mod.PIN_SHOWS, int(auth_mod.PIN_SHOW_WINDOW // 60)),
                               int(auth_mod.PIN_SHOW_WINDOW - (t - shows[0])) + 1)
            self._osc_key_shows = {k: v for k, v in self._osc_key_shows.items() if self._still_paired({"id": k})}
            self._osc_key_shows[device["id"]] = shows + [t]
            key = self.osc.key()
            made = fresh or not key
            if made:
                key = self.osc.make_key()
                self.settings.save()
                try:
                    self.osc.apply()
                except osc_mod.OscError as e:
                    raise ApiError(409, str(e))
        self.log("nxlx-web: OSC key %s device %s (%s) from %s" % ("made new by" if made else "shown to", device["id"], device["name"], client))
        if remote:
            self.support.note(device, "made a new OSC key and knows it" if made else "was shown the OSC key", key=True)
        elif made:
            self.support.key_renewed()
        return {"key": key, "prefix": osc_mod.KEY_PREFIX + key, "example": osc_mod.KEY_PREFIX + key + "/mctl/stop"}

    def remote_allow_refused(self, items, current):
        """D84: the networks of `items` (what OSC would also accept from) that a support session may not add. A way to
        control the box from outside the building would outlive the session, so through the tunnel a network can be
        removed or narrowed, and one added only if it is private or link-local AND a subnet the box is directly
        connected to now (the rule a state target is held to, D82; the tunnel's own network never counts). A list
        that cannot be read is left to the usual check."""
        from . import oscfeedback
        try:
            new = osc_mod.parse_networks(osc_mod.validate_allow(items))
            have = osc_mod.parse_networks(current or [])
        except (osc_mod.OscError, TypeError, ValueError):
            return []
        own = [i.network for i in self.osc.local_nets()]
        bad = []
        for n in new:
            if any(n.version == h.version and n.subnet_of(h) for h in have):
                continue                        # there already, or narrower than one that is
            if n.version == 4 and any(n.subnet_of(p) for p in oscfeedback.PRIVATE) and any(n.subnet_of(o) for o in own):
                continue
            bad.append(str(n))
        return bad

    def ndi_nets(self):
        """The box's own networks now, read once for a run of ndi_on_own_net (reading them starts a program). None
        of them when OSC's manager is missing: then nothing counts as on the box's networks."""
        return self.osc.local_nets() if getattr(self, "osc", None) is not None else []

    def ndi_on_own_net(self, text, nets=None):
        """Whether the host of an NDI address or discovery server ("a.b.c.d" or "a.b.c.d:port") is another device on
        one of the networks the box is directly connected to now, by the rule a state target is held to (D82,
        oscfeedback.not_local): never the box's own address (that would be this box's own discovery server, which no
        session may switch), a network's own or broadcast address, or the tunnel's network (left out by name in
        local_nets, and here also by the support session's own network, should a studio network overlap it). D84 and
        D88: what a settings file brought through remote support may add to the NDI input (BoxCare._remote_parts)."""
        from . import oscfeedback
        host = str(text).partition(":")[0]
        if oscfeedback.not_local(host, self.ndi_nets() if nets is None else nets) is not None:
            return False
        tunnel = self.support.network() if getattr(self, "support", None) is not None else None
        try:
            return not (tunnel is not None and ipaddress.IPv4Address(host) in tunnel)
        except ValueError:
            return False

    def set_osc(self, body, device, client):
        if self.osc is None:
            raise ApiError(404, "OSC is not available")
        if "allow" in body and ((isinstance(device, dict) and device.get("remote")) or self.support.is_remote(client)):
            bad = self.remote_allow_refused(body["allow"], self.settings.data["osc"].get("allow"))
            if bad:
                self.support.refused(device, "adding a network OSC accepts from")
                raise ApiError(403, "through remote support a network OSC accepts from can be removed or narrowed, and one added only if the "
                                    "node is directly connected to it: %s cannot be added; ask someone at the studio" % ", ".join(bad))
        with self.osc.lock:                   # one save at a time (OscManager.lock says why)
            out = self._set_osc(body)
        out["feedback"] = self.osc.feedback_status()
        return out

    def osc_feedback(self, body, device, client):
        """"Send state back" (D82): the Owner's, at the studio, never through the support tunnel. {"on": bool}
        switches it; {"add": {"name", "address", "port"}} names a target; {"remove": {"address", "port"}} takes one
        away. A target is checked against the box's own networks as they are now. Nothing but this route changes
        the switch or the list (POST /api/osc carries its keys over untouched), and no packet ever does."""
        from . import oscfeedback
        if self.osc is None:
            raise ApiError(404, "OSC is not available")
        remote = self._remote_owner(device, client, "where the node sends its state")      # D84
        if not self._still_paired(device):
            raise ApiError(401, "this device is no longer paired")
        if set(body) - {"on", "add", "remove"} or not body:
            raise bad("send on, add or remove")
        with self.osc.lock:
            cfg = self.settings.data["osc"]
            on, targets = oscfeedback.stored(cfg)
            said = []
            if "on" in body:
                if not isinstance(body["on"], bool):
                    raise bad("on must be true or false")
                on = body["on"]
                said.append("switched %s" % ("on" if on else "off"))
            try:
                if "remove" in body:
                    gone = body["remove"] if isinstance(body["remove"], dict) else {}
                    left = [t for t in targets if (t["address"], t["port"]) != (gone.get("address"), gone.get("port"))]
                    if len(left) == len(targets):
                        raise ApiError(404, "that device is not in the list")
                    targets = left
                    said.append("removed a target")
                if "add" in body:
                    if len(targets) >= oscfeedback.MAX_TARGETS:
                        raise bad("at most %d devices can be sent the state; remove one first" % oscfeedback.MAX_TARGETS)
                    oscfeedback._target_form(body["add"])       # the form first: its refusal says more than "no networks"
                    nets = self.osc.local_nets()
                    if not nets:
                        raise ApiError(409, "the node's own network addresses could not be read; try again in a moment")
                    # only the one that is added is checked against the networks: one that went stale with a move
                    # of the box stays in the list (nothing is sent to it) and does not stand in a new one's way
                    new_one = oscfeedback.validate_targets([body["add"]], nets)[0]
                    if any((t["address"], t["port"]) == (new_one["address"], new_one["port"]) for t in targets):
                        raise bad("%s port %d is in the list already" % (new_one["address"], new_one["port"]))
                    targets = targets + [new_one]
                    said.append("added a target")
            except oscfeedback.FeedbackError as e:
                raise bad(str(e))
            new = dict(cfg, feedback_on=on, feedback=targets)
            with self.settings.lock:
                self.settings.data["osc"] = new
            try:
                self.osc.apply()
            except osc_mod.OscError as e:
                with self.settings.lock:
                    self.settings.data["osc"] = cfg      # keep the last working configuration, as _set_osc does
                try:
                    self.osc.apply()
                except osc_mod.OscError:
                    pass
                raise ApiError(409, str(e))
            self.settings.save()
            out = self.osc.feedback_status(fresh=True)
        self.log("nxlx-web: OSC state feedback %s by device %s (%s) from %s; %d target(s), %s"
                 % (", ".join(said), device["id"], device["name"], client, len(targets), "on" if on else "off"))
        if remote:
            self.support.note(device, "changed where the node sends its state over OSC", detail="%s; %d target(s), %s" % (", ".join(said), len(targets), "on" if on else "off"))
        return out

    def _set_osc(self, body):
        cfg = self.settings.data["osc"]
        new = dict(cfg)
        if "enabled" in body:
            if not isinstance(body["enabled"], bool):
                raise bad("enabled must be true or false")
            new["enabled"] = body["enabled"]
        if "port" in body:
            new["port"] = number(body, "port", 1024, 65535, integer=True)
        if "allow" in body:
            try:
                new["allow"] = osc_mod.validate_allow(body["allow"])
            except osc_mod.OscError as e:
                raise bad(str(e))
        try:                                  # the three layers (D78); the key itself is only ever made by the box
            new.update(osc_mod.validate_layers(body, osc_mod.parse_networks(new["allow"])))
        except osc_mod.OscError as e:
            raise bad(str(e))
        new.pop("key", None)                   # the key lives in its own section (OscManager.make_key)
        # D83: the first time OSC is switched on, on a box where it never was on, the paired-device lock comes on
        # with it (OSC has no login). A request that says what it wants for that lock is obeyed; a box where OSC is
        # on or ever was keeps its settings exactly. Any word about the lock from the owner ends "by default".
        if "paired_on" in body:
            new.pop(osc_mod.PAIRED_DEFAULT, None)
        elif new["enabled"] and osc_mod.never_on(self.settings.data):
            new["paired_on"] = True
            new[osc_mod.PAIRED_DEFAULT] = True
        if new["enabled"] or cfg.get("enabled"):
            new[osc_mod.EVER_ON] = True
        if new.get("key_on") and not self.osc.key():
            self.osc.make_key()
        with self.settings.lock:
            self.settings.data["osc"] = new
        try:
            self.osc.apply()
        except osc_mod.OscError as e:
            with self.settings.lock:
                self.settings.data["osc"] = cfg  # keep the last working configuration
            try:
                self.osc.apply()
            except osc_mod.OscError:
                pass
            raise ApiError(409, str(e))
        self.settings.save()
        return self.osc.status(full=True)

    # --- a picture over the video ---------------------------------------------------
    def apply_overlay(self):
        """Make the screen match settings["overlay"]. Called when it changes and when the player restarts (a restart
        loses what was drawn). The masks are combined in a worker (mctl/overlay.py, D100): this returns at once with
        the state, whose "status" says "combining" until the picture is on the screen."""
        self.masks.apply()
        return self.overlay_state()

    def overlay_state(self):
        from . import overlay as overlay_mod
        cfg = self.settings.data["overlay"]
        choices = [n for n in self.media_list() if n.lower().endswith(".png")]
        masks = [dict(m, missing=m["file"] not in choices) for m in overlay_mod.masks_of(cfg)]
        return {"file": overlay_mod.first_on(masks), "on": bool(cfg.get("on")), "masks": masks,
                "max": overlay_mod.MAX_MASKS, "status": dict(self.masks.status), "choices": choices}

    def get_overlay(self, body, device, client):
        return self.overlay_state()

    def set_overlay(self, body, device, client):
        """The masks over the video (D100): PNGs from the media folder, combined in their order, fitted to the screen.

        {"add": "a.png"}, {"remove": "a.png"}, {"mask": "a.png", "mask_on": bool}, {"mask": "a.png", "move": "up" or
        "down"}, and the whole overlay's {"on": bool} or {"toggle": true}. {"file": "logo.png"} is the one picture of
        before: it becomes the first mask, on ("" takes the first mask out). Several may be sent together; they are
        done in that order: file, add, remove, mask, on."""
        from . import overlay as overlay_mod

        def png(key):
            f = body[key]
            if not valid_ref(f) or not f.lower().endswith(".png"):
                raise bad("choose a PNG picture from the media folder")
            return f

        def find(key):
            f = body[key]
            i = next((i for i, m in enumerate(masks) if m["file"] == f), None)
            if not isinstance(f, str) or i is None:
                raise ApiError(404, "that picture is not in the list of masks")
            return i
        # read to write under one take of the lock, so two changes at once (two Adds) both land (review of #152);
        # resolve_media is a stat, cheap enough to do under it
        with self.settings.lock:
            cfg = dict(self.settings.data["overlay"])
            masks = [dict(m) for m in overlay_mod.masks_of(cfg)]
            on = bool(cfg.get("on"))
            if "file" in body:
                if body["file"] == "":
                    masks = masks[1:]
                else:
                    f = png("file")
                    self.resolve_media(f)                                   # 404 for a file that is not there
                    rest = [m for m in masks if m["file"] != f]
                    masks = [{"file": f, "on": True}] + (rest[1:] if len(rest) == len(masks) else rest)
            if "add" in body:
                f = png("add")
                if any(m["file"] == f for m in masks):
                    raise ApiError(409, "%s is in the list already" % f)
                if len(masks) >= overlay_mod.MAX_MASKS:
                    raise bad("up to %d masks; remove one first" % overlay_mod.MAX_MASKS)
                self.resolve_media(f)
                masks.append({"file": f, "on": True})
            if "remove" in body:
                del masks[find("remove")]
            if "mask" in body:
                i = find("mask")
                if "mask_on" not in body and "move" not in body:
                    raise bad("send mask_on or move with mask")
                if "mask_on" in body:
                    if not isinstance(body["mask_on"], bool):
                        raise bad("mask_on must be true or false")
                    masks[i]["on"] = body["mask_on"]
                if "move" in body:
                    j = {"up": i - 1, "down": i + 1}.get(body["move"]) if isinstance(body["move"], str) else None
                    if j is None:
                        raise bad("move must be up or down")
                    if 0 <= j < len(masks):
                        masks[i], masks[j] = masks[j], masks[i]
            if body.get("toggle") is True and "on" not in body:     # a controller's button (D75): the other state
                body = dict(body, on=not on)
            if "on" in body:
                if not isinstance(body["on"], bool):
                    raise bad("on must be true or false")
                if body["on"] and not masks:
                    raise bad("choose a picture first")
                on = body["on"]
            if not masks:
                on = False                              # the last mask taken out: nothing is left to show
            self.settings.data["overlay"] = overlay_mod.stored(masks, on)
            self.settings.save()
        return self.apply_overlay()

    def get_health(self, body, device, client):
        out = self.health.report()
        # D83: OSC on with every lock off is said on the health page, to an Owner and an Operator (who sees the
        # warning and not the settings); a Guest is not told what is open.
        if self.osc is not None and Auth.allows(device, "live"):
            try:
                if osc_mod.is_open(self.settings.data["osc"]):
                    # a "check", not a failure: the summary says warn unless something is really wrong (the panel's
                    # own row already said Check; the review of #124 found the summary still said ok)
                    out = dict(out, osc_open={"state": "warn", "text": osc_mod.OPEN_TEXT},
                               overall="bad" if out.get("overall") == "bad" else "warn")
            except Exception:
                pass
        return out

    # --- remote support (see support.py) --------------------------------------------------
    def _support_clash_networks(self):
        """The IPv4 networks this box is on (not the support tunnel itself), for refusing an overlapping support network."""
        import ipaddress
        out = []
        try:
            for entry in self._ip_json():
                if entry.get("ifname") in ("lo", "wg-nxlx"):
                    continue
                for a in entry.get("addr_info", []):
                    if a.get("family") == "inet" and a.get("local"):
                        out.append(ipaddress.ip_network("%s/%s" % (a["local"], a.get("prefixlen", 32)), strict=False))
        except Exception:
            pass
        return out

    def _support(self, fn, body, device, client):
        from . import support as support_mod
        try:
            return fn(body, device, client)
        except support_mod.SupportApiError as e:
            raise ApiError(e.status, e.message)

    def get_support(self, body, device, client):
        return self._support(lambda b, d, c: self.support.status(d, c), body, device, client)

    def set_support(self, body, device, client):
        return self._support(self.support.set_config, body, device, client)

    def start_support(self, body, device, client):
        return self._support(self.support.start, body, device, client)

    def extend_support(self, body, device, client):
        return self._support(self.support.extend, body, device, client)

    def stop_support(self, body, device, client):
        return self._support(self.support.stop, body, device, client)

    def support_login(self, body, device, client):
        return self._support(lambda b, d, c: self.support.login(b, c), body, device, client)

    # --- other nodes on the network (D127, mctl/FLEET.md) --------------------------------------
    def get_nodes(self, body, device, client):
        """The other nodes this one can see by mDNS, and the state of its own announcement. An Operator's and an
        Owner's; a Guest has no route. Names, addresses, ports, tiers and versions that strangers on the network
        announced: nothing from this node's files, settings or devices."""
        if self.fleet is None:
            return {"self": None, "nodes": [], "scanning": False, "error": None, "discovery": {"on": False, "state": "off", "detail": ""}}
        out = self.fleet.view()
        out["handover"] = self._handover_view(device)
        opens = set(out["handover"].pop("opens", ()))
        out["nodes"] = [dict(r, carry=r.get("id") in opens and bool(r.get("https"))) for r in out.get("nodes", [])]
        return out

    def _handover_view(self, device):
        """For the Nodes list (D132, slice 5): whether this device may open another node without its PIN, why not, and the ids of the
        nodes it would open that way (popped by get_nodes into a `carry` mark on each row). A node opens that way when this node
        approves it and the held list does not say it takes nobody from here; one accepted by fingerprint decides for itself."""
        why = None
        if self.tickets is None or self.handover is None:
            why = "this node does not hand devices to other nodes"
        elif not getattr(self.request, "secure", False):
            why = "this panel is open over plain http: open the node's https address to open other nodes without their PIN"
        else:
            why = self.tickets.may_carry(device)
        carried = bool(self.tickets is not None and self.tickets.carried(device))
        opens = []
        if why is None:
            for node_id, _name, _key in self.handover.approved_nodes():
                if self.handover.their_carry(node_id) != "none":
                    opens.append(node_id)
        return {"may": why is None, "why": why, "carried": carried, "opens": opens}

    def handover_forms(self):
        """The https origins the panel's page may post a hand-over form to (design 5, step 3): every address and .local name
        that discovery has already seen for a node this node approves, with its port. Read from what is known, never by
        asking the network. At most 32, each of the one shape server.CSP_ORIGIN allows. [] when hand-overs are not built."""
        if self.fleet is None or self.handover is None or self.tickets is None:
            return []
        from .fleet import local_enough
        from .peer import _NAME
        try:
            approved = {node_id for node_id, _name, _key in self.handover.approved_nodes() if self.handover.their_carry(node_id) != "none"}
            rows = self.fleet.known()
        except Exception as e:                     # the page still loads, with no other node in its policy
            self.log("nxlx-web: the nodes for the page's policy could not be read: %s" % (e,))
            return []
        # The address this node last checked by certificate for each trusted node comes first, then at most 4 others per node,
        # a node at a time, so whoever announces a trusted node's id at many addresses cannot push the real one past the 32
        # (review of PR 276). The rest is what discovery says, which anybody on the network can say.
        peers = getattr(self, "peers", None)
        checked = dict(getattr(peers, "verified", {}) or {}) if peers is not None else {}
        first = [checked[i] for i in sorted(approved) if isinstance(checked.get(i), str)]
        per = {}
        for r in rows:
            port = r.get("port")
            if r.get("id") not in approved or not r.get("https") or not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535:
                continue
            tail = "" if port == 443 else ":%d" % port
            address = r.get("address")
            if not isinstance(address, str) or not local_enough(address):       # (the peer client never sends a browser there either)
                continue
            mine = per.setdefault(r["id"], [])
            mine.append("https://%s%s" % ("[%s]" % address if ":" in address else address, tail))
            name = r.get("name")
            if isinstance(name, str) and _NAME.fullmatch(name):
                mine.append("https://%s.local%s" % (name.lower(), tail))
        out, seen = [], set()
        for o in first:
            if o not in seen:
                seen.add(o)
                out.append(o)
        lists = [[o for o in dict.fromkeys(per[i]) if o not in seen][:4] for i in sorted(per)]
        for k in range(4):
            for lst in lists:
                if k < len(lst) and lst[k] not in seen:
                    seen.add(lst[k])
                    out.append(lst[k])
        return out[:32]

    def set_nodes_discovery(self, body, device, client):
        """{"on": bool}: the Owner's switch for announcing this node and looking for others (off removes the avahi
        service file and stops the questions)."""
        if not isinstance(body, dict) or set(body) != {"on"} or not isinstance(body["on"], bool):
            raise bad('send {"on": true} or {"on": false}')
        with self.settings.lock:
            section = self.settings.data.get("fleet")
            self.settings.data["fleet"] = dict(section if isinstance(section, dict) else {}, discovery=body["on"])
            self.settings.save()
        self.event("network", "Discovery of other nodes was switched %s." % ("on" if body["on"] else "off"))
        if self.fleet is None:
            return {"on": body["on"], "state": "off", "detail": ""}
        self.fleet.tick(force=True)
        return self.fleet.status()

    # --- which other nodes this one trusts (D132, mctl/handover.py): the Owner's, over the secure connection only -------
    def _handover(self):
        if self.handover is None:
            raise ApiError(404, "not available on this node")
        if not getattr(self.request, "secure", False):
            raise ApiError(403, "this is done over the secure connection only: open the node's https address")
        return self.handover

    @staticmethod
    def _handover_call(fn, *args, **kw):
        from .handover import HandoverError
        from .peer import PeerError
        from .ticket import TicketError
        try:
            return fn(*args, **kw)
        except (HandoverError, PeerError, TicketError) as e:
            raise ApiError(e.status, e.message)

    def _peers(self):
        self._handover()
        if self.peers is None:
            raise ApiError(404, "not available on this node")
        return self.peers

    @staticmethod
    def _node_id(body, keys):
        from . import fleetlist
        if not isinstance(body, dict) or set(body) != keys or not isinstance(body.get("id"), str) or not fleetlist.ID_WORD.fullmatch(body["id"]):
            raise bad("send: %s (the id is the node's 32 hex digits, as the Nodes list shows it)" % ", ".join(sorted(keys)))
        return body["id"]

    def get_fleet(self, body, device, client):
        """The Owner's view of the trust between nodes: names, the list's serial, this node's own fingerprint and the
        switch. No key of another node, no signature, no ticket."""
        return self._handover().status()

    def set_fleet_accept(self, body, device, client):
        """{"on": bool}: "Accept devices from other nodes", off by default. Only an Owner (a carried Owner too); this is the lock
        on pairing from other nodes. Turning it off signs out every device carried here at once; the list and the
        acceptances stay."""
        h = self._handover()
        if not isinstance(body, dict) or set(body) != {"on"} or not isinstance(body["on"], bool):
            raise bad('send {"on": true} or {"on": false}')
        h.set_accepting(body["on"])
        gone = 0 if body["on"] else self.auth.revoke_node_devices()
        self.event("handover", "Accepting devices from other nodes was switched %s%s." % (
            "on" if body["on"] else "off", (" (%d carried device%s signed out)" % (gone, "" if gone == 1 else "s")) if gone else ""), device.get("name"))
        return h.status()

    def post_handover_ticket(self, body, device, client):
        """{"to": node id, "proof": sha-256 of a value only the page keeps}: a one-time ticket, good for 60 seconds, for this device
        to open that node signed in (D132). An Operator or an Owner paired over https; never a support login. The node is one
        this node approves and has just checked; the answer says where to post the form."""
        self._handover()
        if self.tickets is None:
            raise ApiError(404, "not available on this node")
        return self._handover_call(self.tickets.make, device, body, getattr(self.request, "host", None))

    def post_fleet_list(self, body, device, client):
        """{"list": text of fleet.json, "sig": text of fleet.sig}: the owner's signed list, checked against the pinned root."""
        h = self._handover()
        if not isinstance(body, dict) or set(body) != {"list", "sig"} or not all(isinstance(body[k], str) for k in body):
            raise bad('send {"list": the text of fleet.json, "sig": the text of fleet.sig}')
        return self._handover_call(h.take_list, body["list"].encode("utf-8", "surrogatepass"), body["sig"], device.get("name"))

    def post_fleet_accepted(self, body, device, client):
        """{"id", "carry", "typed"}: accept another node by the fingerprint of its key. The name and the key come from the
        node's own card, fetched over a connection this node checks (its certificate from the pinned root, covering the
        address, matching the card); the caller never supplies them. `typed` is what the Owner read on THAT node's own panel."""
        peers = self._peers()
        node_id = self._node_id(body, {"id", "carry", "typed"})
        return self._handover_call(peers.accept, node_id, body["carry"], body["typed"], device.get("name"))

    def post_fleet_accepted_look(self, body, device, client):
        """{"id"}: the name and key fingerprint of a node on the network, from its card over the checked connection, for the
        Owner to compare with what that node's own panel shows. Accepting still needs the fingerprint typed."""
        peers = self._peers()
        return self._handover_call(peers.look, self._node_id(body, {"id"}))

    def post_fleet_sync(self, body, device, client):
        """Hello to every approved node: lists and removals catch up. Returns one line per node."""
        peers = self._peers()
        if not isinstance(body, dict) or body:
            raise bad("send {}")
        return {"nodes": self._handover_call(peers.sync)}

    def post_fleet_remove(self, body, device, client):
        """{"id": a node's id}: remove a node of the approved set from this cluster (D132, design section 9). Its key goes on the deny
        list at once, its fingerprint acceptance goes, every device it carried is signed out here (the sweep), and the removal is
        pushed to every approved node this node can reach; the others hear it the next time they talk to anybody. Only an Owner (a
        carried Owner too). Answers the status and how many carried devices were signed out."""
        h = self._handover()
        node_id = self._node_id(body, {"id"})
        before = self._carried_from(node_id)
        done = self._handover_call(h.remove_node, node_id, device.get("name"))
        gone = max(0, before - self._carried_from(node_id))
        own = (h.own()[1] or "this node")
        self.event("handover", "%s was removed from this cluster by %s (on %s). %d device%s it carried %s signed out." % (
            done["name"], device.get("name") or "an Owner", own, gone, "" if gone == 1 else "s", "was" if gone == 1 else "were"), device.get("name"))
        if self.peers is not None:
            self.peers.spread()
        out = h.status()
        out["signed_out"] = gone
        return out

    def _carried_from(self, node_id):
        return sum(1 for r in self.auth.node_records() if r["node"] == node_id)

    def post_fleet_allow(self, body, device, client):
        """{"n": the removal's number, "epoch": the epoch the status showed, "typed": its fingerprint}: allow a removed node again, on
        this node only. A tombstone one epoch above is kept here and never sent to a peer, so no copy of the old removal
        undoes this and no peer can do it for this node. The node must still be on the signed list or accepted again."""
        h = self._handover()
        if not isinstance(body, dict) or set(body) != {"n", "epoch", "typed"} or not isinstance(body["typed"], str):
            raise bad('send {"n": the removal\'s number, "epoch": the epoch the status showed, "typed": the node\'s fingerprint}')
        return self._handover_call(h.allow_again, body["n"], body["typed"], body["epoch"], device.get("name"))

    def post_fleet_allow_by(self, body, device, client):
        """{"by": a node's name}: allow again everything that node sent as a removal, on this node only (the way back from a node that
        denied the others)."""
        h = self._handover()
        if not isinstance(body, dict) or set(body) != {"by"} or not isinstance(body["by"], str):
            raise bad('send {"by": the name of the node that sent the removals}')
        return self._handover_call(h.allow_again_by, body["by"], device.get("name"))

    def post_fleet_accepted_remove(self, body, device, client):
        h = self._handover()
        if not isinstance(body, dict) or set(body) != {"id"} or not isinstance(body["id"], str):
            raise bad('send {"id": the node\'s id}')
        return self._handover_call(h.remove_acceptance, body["id"], device.get("name"))

    # --- multi-box sync and the video wall (see sync.py) ------------------------------------
    def get_sync(self, body, device, client):
        return self.sync.status()

    def set_sync(self, body, device, client):
        from . import sync as sync_mod
        if not self.registry.enabled("wall"):
            raise ApiError(409, "turn on the Video wall and sync module in System first")
        with self.settings.lock:
            try:
                cfg = sync_mod.validate(body, self.settings.data["sync"])
            except sync_mod.SyncError as e:
                raise bad(str(e))
            self.settings.data["sync"] = cfg
            self.settings.save()
        self.sync.apply()
        return self.sync.status()

    # --- projection mapping ------------------------------------------------------------
    def get_mapper(self, body, device, client):
        return self.mapper.state()

    def set_mapper(self, body, device, client):
        from . import mapper as mapper_mod
        if not self.registry.enabled("mapper"):
            raise ApiError(409, "turn on the Projection mapper module in System first")
        try:
            return self.mapper.handle(body)
        except mapper_mod.MapperError as e:
            raise bad(str(e))

    def mapper_controllers(self, body, device, client):
        """{"allow": true | false}: the owner's switch "Controllers may adjust the mapping" (full access)."""
        from . import mapper as mapper_mod
        if not self.registry.enabled("mapper"):
            raise ApiError(409, "turn on the Projection mapper module in System first")
        if set(body) != {"allow"}:
            raise bad("send allow: true or false")
        try:
            return self.mapper.set_remote_allowed(body["allow"])
        except mapper_mod.MapperError as e:
            raise bad(str(e))

    def mapper_nudge(self, body, device, client):
        """Mapping mode from a controller (D75, mctl/mapper.py "from a controller"). Only a MIDI controller or OSC may
        call it: the route is for presenters, and a presenter's phone must not get a way round the full access
        that the Mapping screen asks for. It does nothing unless the owner's switch is on."""
        from . import mapper as mapper_mod
        if not (isinstance(device, dict) and device.get("id") in ("midi", "osc")):
            raise ApiError(403, "only a controller uses this; the Mapping screen is for a full-access device")
        if not self.registry.enabled("mapper"):
            raise ApiError(409, "turn on the Projection mapper module in System first")
        try:
            return self.mapper.remote(body)
        except mapper_mod.MapperError as e:
            raise ApiError(409, str(e))

    def apply_mapper(self):
        """Put the mapping back on a player that restarted (it lost its shaders)."""
        self.mapper.apply()

    # --- projectors (PJLink) -------------------------------------------------------
    def _pjlink(self, entry):
        """The link for power, input and mutes: PJLink, or Epson control for a projector set to Epson alone (D99)."""
        from . import projector as projector_mod
        if projector_mod.protocol_of(entry) == "epson":
            return projector_mod.EpsonLink(entry["host"], lock_port=entry["port"])
        return projector_mod.PJLink(entry["host"], entry["port"], entry["password"])

    def _escvp(self, entry):
        """Epson control (ESC/VP.net) for the picture settings and freeze (D99); the same lock as its PJLink."""
        from . import projector as projector_mod
        return projector_mod.EscVp(entry["host"], lock_port=entry["port"])

    def log(self, line):
        print(line, flush=True)       # to the journal, like every other line of the panel service

    def _need_projectors(self):
        if not self.registry.enabled("projector"):
            raise ApiError(409, "turn on the Projector control module in System first")

    def get_projectors(self, body, device, client):
        """The projectors, without their passwords: what each said it is, its inputs with their labels, and the
        last status the background check got (nothing is asked here)."""
        from . import projector as projector_mod
        enabled = self.registry.enabled("projector")
        if enabled:
            self.projectors.viewed()          # someone is looking: check every 10 seconds for a while (D99)

        def one(p):
            details, labels = p.get("details") or None, p.get("labels") or {}
            return {"id": p["id"], "name": p["name"], "host": p["host"], "port": p["port"], "has_password": bool(p["password"]),
                    "protocol": projector_mod.protocol_of(p), "details": details,
                    "inputs": [{"code": c, "name": projector_mod.input_name(c), "label": labels.get(c, "")}
                               for c in (details or {}).get("inputs") or []],
                    "status": self.projectors.status(p["id"]) if enabled else None}
        return {"enabled": enabled, "projectors": [one(p) for p in self.settings.data["projectors"]]}

    def set_projectors(self, body, device, client):
        """{"add": {name, host, port, password}}, {"remove": id}, {"label": {"id", "input", "label"}} or
        {"edit": {"id", name?, host?, port?, password?}}. An edit checks what was sent exactly as an add does. A
        field left out keeps its value: no password field keeps the stored password, an empty one takes it away.
        A new host or port keeps the labels, drops the stored details and the status, and the background check
        starts over at the new address (nothing more goes to the old one); a new name changes nothing else."""
        from . import projector as projector_mod
        self._need_projectors()
        if "test" in body:
            return self._projector_test(body["test"], device, client)
        entry = change = retire = None
        if "add" in body or "edit" in body:
            try:
                if "add" in body:
                    entry = projector_mod.validate(body["add"])
                else:
                    want = body["edit"]
                    old = next((p for p in self.settings.data["projectors"] if isinstance(want, dict) and p["id"] == want.get("id")), None)
                    if isinstance(want, dict) and isinstance(want.get("id"), str) and old is None:
                        raise ApiError(404, "no such projector")
                    change = projector_mod.validate_edit(old, want)
                    entry = dict(old, **change)
                    if (entry["host"], entry["port"]) == (old["host"], old["port"]):
                        entry = None              # the address stays: it was checked when it was added, and is before every command
                if entry is not None:
                    addr = projector_mod.private_address(entry["host"])      # refuse a public address now; a name lookup is slow, so outside the lock
            except projector_mod.ProjectorError as e:
                raise bad(str(e))
            for p in list(self.settings.data["projectors"]) if entry is not None else []:      # the same device under another spelling is one projector, not two
                if p["port"] != entry["port"] or p["id"] == entry["id"]:      # an edit is never a duplicate of itself
                    continue
                try:
                    same = projector_mod.private_address(p["host"]) == addr
                except projector_mod.ProjectorError:
                    same = False
                if same or p["host"].lower() == entry["host"].lower():
                    raise ApiError(409, "that projector is already in the list as %s" % p["name"])
        with self.settings.lock:
            items = list(self.settings.data["projectors"])
            try:
                if change is not None:
                    at = [i for i, p in enumerate(items) if p["id"] == body["edit"]["id"]]
                    if not at:                    # removed while the address was being looked up
                        raise ApiError(404, "no such projector")
                    cur = items[at[0]]
                    new = dict(cur, **change)
                    if new.get("protocol") == "pjlink":
                        del new["protocol"]       # PJLink is no key, as before D99
                    if (new["host"], new["port"]) != (cur["host"], cur["port"]):
                        if entry is None or (entry["host"], entry["port"]) != (new["host"], new["port"]):
                            raise ApiError(409, "that projector was changed from another device; try again")      # not the address that was checked
                        new.pop("details", None)      # what the old address said it is; the labels stay
                        retire = new["id"]
                    items[at[0]] = new
                elif entry is not None:
                    if len(items) >= projector_mod.MAX_PROJECTORS:
                        raise bad("at most %d projectors" % projector_mod.MAX_PROJECTORS)
                    items.append(entry)
                elif "remove" in body:
                    if not any(p["id"] == body["remove"] for p in items):
                        raise ApiError(404, "no such projector")
                    items = [p for p in items if p["id"] != body["remove"]]
                elif "label" in body:
                    want = body["label"]
                    if not isinstance(want, dict) or not isinstance(want.get("id"), str):
                        raise bad("label must be {id, input, label}")
                    at = [i for i, p in enumerate(items) if p["id"] == want.get("id")]
                    if not at:
                        raise ApiError(404, "no such projector")
                    old = items[at[0]]
                    label = projector_mod.validate_label((old.get("details") or {}).get("inputs") or [], want.get("input"), want.get("label"))
                    labels = dict(old.get("labels") or {})
                    labels.pop(want["input"], None)
                    if label:
                        labels[want["input"]] = label
                    items[at[0]] = dict(old, labels=labels)
                else:
                    raise bad("send add, edit, remove, label or test")
            except projector_mod.ProjectorError as e:
                raise bad(str(e))
            self.settings.data["projectors"] = items
            self.settings.save()
            if retire:                    # with the save, under the same lock: no answer from the old address is kept after it
                self.projectors.retire(retire)
        self.projectors.apply()           # a new projector is identified and checked in the background; a removed one is let go
        if change is not None and not retire:
            self.projectors.poke(body["edit"]["id"])      # a new password: the status says at once whether it is right
        return self.get_projectors({}, device, client)

    def _projector_test(self, want, device, client):
        """{"test": {host, port?, password?}} before a projector is added, or {"test": {"id"}} for one in the list
        (its stored password is used): who answers there over PJLink and over Epson control, whether a password is
        needed and whether the one given was right. Nothing is saved and nothing is changed on the projector; the
        password is never in the answer or the journal. Bounded: both are asked at once, at most 20 seconds."""
        from . import projector as projector_mod
        if not isinstance(want, dict):
            raise bad("test must be {host, port, password} or {id}")
        if "id" in want:
            p = next((x for x in self.settings.data["projectors"] if x["id"] == want["id"]), None)
            if p is None:
                raise ApiError(404, "no such projector")
            host, port, password = p["host"], p["port"], p["password"]
        else:
            try:
                clean = projector_mod.validate({k: want[k] for k in ("host", "port", "password") if k in want})
            except projector_mod.ProjectorError as e:
                raise bad(str(e))
            host, port, password = clean["host"], clean["port"], clean["password"]
        try:
            found = projector_mod.probe(host, port, password)
        except projector_mod.ProjectorError as e:
            raise bad(str(e))
        self.log("nxlx-web: projector test at %s by device %s (%s) from %s: PJLink %s, Epson control %s"
                 % (host, (device or {}).get("id"), (device or {}).get("role"), client,
                    "answers" if found["pjlink"]["ok"] else "no", "answers" if found["epson"]["ok"] else "no"))
        return {"test": found}

    def _projector_change(self, targets, action, value, device, client):
        """The journal line for a change (not a status check). A support login's is also in its session's log, by
        Api.handle (Support.used), as for every route."""
        names = ", ".join(p["name"] for p in targets)[:120]
        said = action + ("" if value is None else " %s" % value)
        self.log("nxlx-web: projector %s: %s by device %s (%s) from %s" % (json.dumps(names), said, (device or {}).get("id"), (device or {}).get("role"), client))

    REMOTE_OFF = "switching projectors off is done by someone in the room, not through remote support"

    def through_support(self, device, client):
        return bool(self.support.is_remote(client) or (isinstance(device, dict) and device.get("remote")))

    def refuse_remote_off(self, device, client, what):
        """D99: a projector is never switched off through remote support, by any route: a group, a scene, a scene
        changed to do it, a schedule entry added or changed to do it. What the owner planned runs as before."""
        if self.through_support(device, client):
            self.support.refused(device, what, detail="off")
            raise ApiError(403, self.REMOTE_OFF)

    # Through remote support (D84, D99): a helper does not switch a projector off (he cannot see the room, and someone
    # there may be using it) and does not change its picture settings, which stay after the session.
    PROJECTOR_REMOTE_DENY = ("off", "brightness", "light", "colour_mode")
    PROJECTOR_EPSON = ("freeze", "unfreeze", "brightness", "light", "colour_mode")

    def projector_action(self, body, device, client):
        """{"id": projector id or "all", "action": one of PROJECTOR_ACTIONS, "background"?: bool}.
        "mute" and "unmute" are picture and sound together; "volume_up" and "volume_down" are one speaker step (PJLink
        class 2; a projector that does not take it says so, and nothing is sent to one that said it is class 1); "input" needs one projector and {"input": "31"}, a
        code from that projector's own list; "identify" reads the projector's details again.
        With "background" the commands are sent from a thread of their own and the answer is {"started": true}; OSC
        uses that, so an unplugged projector never delays the next cue."""
        from . import projector as projector_mod
        self._need_projectors()
        action, pid = body.get("action"), body.get("id", "all")
        if action not in self.PROJECTOR_ACTIONS:
            raise bad("action must be one of: " + ", ".join(self.PROJECTOR_ACTIONS))
        if not isinstance(body.get("background", False), bool):
            raise bad("background must be true or false")
        if action in self.PROJECTOR_REMOTE_DENY and self.through_support(device, client):
            self.support.refused(device, "a projector change that is made in the room", detail=action)
            raise ApiError(403, "switching a projector off and changing its picture settings are done by someone in the room, not through remote support")
        targets = [p for p in self.settings.data["projectors"] if pid == "all" or p["id"] == pid]
        if not targets:
            raise ApiError(404, "no such projector" if pid != "all" else "no projectors added")
        value = body.get("value")
        if action in self.PROJECTOR_EPSON:
            if action not in ("freeze", "unfreeze") and pid == "all":
                raise bad("choose one projector to change its picture")
            if not any(projector_mod.epson(p) for p in targets):
                raise ApiError(409, "freeze and the picture settings need Epson control: edit the projector and choose PJLink and Epson control")
            targets = [p for p in targets if projector_mod.epson(p)]
            if action == "brightness" and (isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 255):
                raise bad("brightness is a whole number from 0 to 255")
            if action == "light" and value not in ("normal", "eco"):
                raise bad("light is normal or eco")
            if action == "colour_mode":
                cur = ((self.projectors.status(pid).get("picture") or {}).get("colour_mode"))
                if not isinstance(value, str) or (value not in projector_mod.COLOUR_MODES and value != cur):
                    raise bad("that is not a colour mode the node knows")
            if action in ("brightness", "light", "colour_mode"):
                action = (action, value)
        elif "value" in body:
            raise bad("value is only for brightness, light and colour_mode")
        if action == "input":
            if pid == "all":
                raise bad("choose one projector to switch its input")
            known = (targets[0].get("details") or {}).get("inputs") or []
            if not known:
                raise ApiError(409, "the projector's inputs are not known yet; use Refresh details while it is on")
            if not isinstance(body.get("input"), str) or body["input"] not in known:
                raise bad("that is not one of this projector's inputs")
            action = ("input", body["input"])
        if body["action"] not in self.PROJECTOR_EPSON:
            self.room.supersede([p["id"] for p in targets], action)     # a scene's step of this kind still to come is dropped: this choice is newer
        if body["action"] not in ("state", "identify"):
            self._projector_change(targets, body["action"], value if body["action"] in self.PROJECTOR_EPSON else body.get("input"), device, client)
        if body.get("background"):
            def run():
                failed = [r["error"] for r in self._projector_run(targets, action).values() if not r["ok"]]
                if failed:
                    self.log("nxlx-web: projector %s (from %s): %s" % (body["action"], client, "; ".join(failed)))
            threading.Thread(target=run, name="projector", daemon=True).start()
            return {"started": True}
        results = self._projector_run(targets, action)
        if len(targets) == 1 and not results[targets[0]["id"]]["ok"]:
            raise ApiError(502, results[targets[0]["id"]]["error"])
        return {"results": results}

    PROJECTOR_WAIT = 30.0     # a name lookup is the only unbounded step; nobody waits longer than this
    PROJECTOR_ACTIONS = ("on", "off", "mute", "unmute", "mute_picture", "unmute_picture", "mute_sound", "unmute_sound",
                         "volume_up", "volume_down", "input", "identify", "state") + PROJECTOR_EPSON

    def _projector_picture(self, p, what, value):
        """Brightness (0 to 255; the projector keeps the nearest step it has, so it may read back a little
        different), the light (normal or eco) or the colour mode, over Epson control. Raises ProjectorError."""
        from . import projector as projector_mod
        esc = self._escvp(p)
        if what == "brightness":
            esc.send("BRIGHT %d" % value)
        elif what == "light":
            esc.send("LUMINANCE %s" % ("01" if value == "eco" else "00"))
        else:
            if self.projectors.status(p["id"]).get("power") != "on":      # a refusal in standby would say nothing of the mode
                raise projector_mod.ProjectorError("the projector must be on to change its colour mode", "ERR3")
            try:
                esc.send("CMODE %s" % value)
            except projector_mod.ProjectorError as e:
                if e.code == "ERR":
                    self.projectors.mode_result(p["id"], value, False)
                    raise projector_mod.ProjectorError("this projector does not have colour mode %s (it refused it); it is not offered again" % value, "ERR")
                raise
            self.projectors.mode_result(p["id"], value, True)
        return {"ok": True}

    def _projector_run(self, targets, action):
        """Send `action` to every target at once; {id: {"ok", "power"?, "pending"?, "error"?}}."""
        from . import projector as projector_mod
        results = {}

        def one(p):
            link = self._pjlink(p)
            try:
                if action in ("on", "off"):
                    link.power(action == "on")
                    results[p["id"]] = {"ok": True}
                elif action in ("freeze", "unfreeze"):
                    self._escvp(p).send("FREEZE ON" if action == "freeze" else "FREEZE OFF")
                    results[p["id"]] = {"ok": True}
                elif isinstance(action, tuple) and action[0] != "input":
                    results[p["id"]] = self._projector_picture(p, action[0], action[1])
                elif isinstance(action, tuple):                 # ("input", code); "pending": it is being retried
                    results[p["id"]] = dict(self.projectors.set_input(p, action[1]), ok=True)
                elif action == "identify":
                    self.projectors.identify(p)
                    results[p["id"]] = {"ok": True}
                elif action in ("volume_up", "volume_down"):
                    if str((p.get("details") or {}).get("class") or "") == "1":     # it said class 1 when it was identified: no SVOL to send
                        raise projector_mod.ProjectorError(projector_mod.NO_VOLUME, "novolume")
                    link.volume(action == "volume_up")
                    results[p["id"]] = {"ok": True}
                elif action != "state":
                    verb, _, what = action.partition("_")
                    link.mute(verb == "mute", what or "both")
                    results[p["id"]] = {"ok": True}
                else:
                    results[p["id"]] = {"ok": True, "power": link.state()}
            except projector_mod.ProjectorError as e:
                results[p["id"]] = {"ok": False, "error": str(e)}
            except Exception as e:      # never leave a projector without an answer
                results[p["id"]] = {"ok": False, "error": "error: %s" % e}
            finally:
                self.projectors.poke(p["id"])                   # the panel's status follows at once, after a failure too
        # All at once: eight projectors that are off the network cost one timeout, not eight.
        workers = [threading.Thread(target=one, args=(p,), daemon=True) for p in targets]
        for w in workers:
            w.start()
        end = time.monotonic() + self.PROJECTOR_WAIT
        for w in workers:
            w.join(max(0, end - time.monotonic()))
        return {p["id"]: dict(results.get(p["id"]) or {"ok": False, "error": "the projector did not answer in time"}) for p in targets}

    # --- audio output --------------------------------------------------
    def _audio_devices(self):
        """mpv's list of sound outputs, [{"name", "description"}]; raises ApiError 503 if the player is down."""
        lst = self._player_call(self.player.ipc.request, "get_property", "audio-device-list")
        return [{"name": d["name"], "description": str(d.get("description", ""))[:120]}
                for d in (lst or []) if isinstance(d, dict) and isinstance(d.get("name"), str)]

    SOUND_ROOT = "/"        # where /proc/asound and /sys/class/drm are read for a PC's HDMI sound (tests point it at a fake tree)
    SOUND_RUN = None        # stands in for subprocess.run when amixer is asked (tests); None runs the real amixer

    _UNREAD = object()
    _pc_lock = threading.Lock()     # the PC pick below is read and changed by the request threads and autostart's

    def _is_pi(self):
        return str((self.board or {}).get("kind", "")).startswith("pi")

    def _pc_screens(self):
        """hardware.hdmi_sound_screens(), or None when the read failed (amixer failing or timing out)."""
        try:
            return hardware.hdmi_sound_screens(self.SOUND_ROOT, self.SOUND_RUN)
        except Exception:
            return None

    def _auto_audio(self, names, screens=_UNREAD, conns=None):
        """The sound output "automatic" means: on a Pi, HDMI on the connected port (the picture and the sound go to
        the same screen); otherwise mpv's own choice, which on a Pi is the headphone jack (found on a real Pi 4).
        On a PC (any board that is not a Pi), the HDMI or DisplayPort sound device of the screen the picture is on,
        when it can be told (J-155, D137); mpv's own choice there is the analog jack. When it cannot be told, mpv's own
        choice, as before. `screens` is the PC's HDMI screens, and `conns` hardware.drm_connectors(), when the caller
        has read them already."""
        if conns is None:
            conns = hardware.drm_connectors()
        for c in conns:
            m = re.fullmatch(r"HDMI-A-([0-9])", c["connector"])
            if m and c["status"] == "connected":
                want = "alsa/sysdefault:CARD=vc4hdmi%d" % (int(m.group(1)) - 1)
                if want in names:
                    return want
        if self._is_pi():
            return "auto"
        if screens is self._UNREAD:
            screens = self._pc_screens()
        try:
            return self._pc_steady(names, conns, screens)
        except Exception:       # the sound must never stop on a file this could not read
            return "auto"

    def _pc_steady(self, names, conns, screens):
        """The PC pick, held steady (the review of J-155): ensure_audio asks every few seconds, and a read that fails,
        times out or comes back empty (a jack that drops for a moment while a screen changes mode) must not move the
        sound to the analog jack and back in a show. So such a read keeps the last pick; a new pick for the same
        screen is taken only when two reads in a row give it. The first pick, and a pick for another screen (the
        output was changed on purpose), are taken at once."""
        connector = self._picture_connector(conns)
        with self._pc_lock:
            st = self.__dict__.setdefault("_pc_pick", {"name": None, "connector": None, "pending": None})
            if not screens:
                st["pending"] = None
                if st["name"] is not None and (st["name"] == "auto" or st["name"] in names):
                    return st["name"]
                return "auto"
            candidate = self._pc_screen_sound(names, conns, connector, screens) or "auto"
            if st["name"] is None or connector != st["connector"] or candidate == st["name"] or st["pending"] == candidate:
                st.update(name=candidate, connector=connector, pending=None)
                return candidate
            st["pending"] = candidate
            return st["name"] if st["name"] == "auto" or st["name"] in names else "auto"

    def _picture_connector(self, conns):
        """The connector the picture is on: the one the player said it draws on, else the chosen output when it is
        connected, else the first connected HDMI screen, then DisplayPort (as the player's own choice goes, D128)."""
        connected = [c["connector"] for c in conns if c.get("status") == "connected"
                     and hardware.connector_kind(c["connector"]) in ("hdmi", "dp")]
        screen = getattr(self, "screen", None)
        if screen is not None:
            try:
                using = (screen.report() or {}).get("connector")
            except Exception:
                using = None
            if using:
                return using if using in connected else None     # drawn on a screen without HDMI sound (VGA, a panel)
            try:
                saved = screen.saved_output()
            except Exception:
                saved = None
            if saved in connected:
                return saved
        for kind in ("hdmi", "dp"):
            for name in connected:
                if hardware.connector_kind(name) == kind:
                    return name
        return None

    def _pc_screen_sound(self, names, conns, connector, screens):
        """mpv's name for the sound device of the screen `connector` (the picture's), when mpv lists it; else None."""
        if not connector:
            return None
        pcm = hardware.hdmi_sound_for(connector, conns, self.SOUND_ROOT, self.SOUND_RUN, screens=screens)
        if not pcm:
            return None
        wants = ["alsa/plughw:CARD=%s,DEV=%d" % (pcm["card_id"], pcm["device"])]        # the one measured on the M710q
        if pcm["hdmi_index"] is not None:
            wants.append("alsa/hdmi:CARD=%s,DEV=%d" % (pcm["card_id"], pcm["hdmi_index"]))
        for want in wants:
            if want in names:
                return want
        return None

    SEVERAL_SCREENS = "Several HDMI screens: choose the sound output by hand"

    def _automatic_note(self, automatic_is, screens):
        """What the sound section says when Automatic could not pick a screen's sound on a PC with several HDMI screens
        (D137); "" otherwise. `screens` is the read _auto_audio used."""
        if automatic_is != "auto" or self._is_pi() or not screens:
            return ""
        return self.SEVERAL_SCREENS if len(screens) > 1 else ""

    def _started_playing(self, capture=False, ndi=False, live=False):
        """Something is about to be on screen: take any on-screen pairing PIN off it at once, and stop a live input
        that is no longer shown (its helper must not keep the device, or the NDI source, busy).

        A live source (NDI, the capture input, a stream: `live`) plays at speed 1 whatever the Mix speed is. A source
        that arrives in real time cannot be played faster than it comes: on a Pi 4 an NDI source at 1.86 made mpv
        drop some 4800 frames in five minutes (2026-10-08). The Mix speed is kept, not changed, and is given back to
        the player when the next thing that is not live is played."""
        if self.pinscreen is not None:
            self.pinscreen.clear()
        if not capture:
            self._stop_capture()
        if not ndi:
            self._stop_ndi()
        self._hold_speed(bool(live or capture or ndi))

    SPEED_SETTLE = 3.0                             # seconds a hold must have lasted before "nothing live plays" is believed

    def _hold_speed(self, live):
        """Hold the player at speed 1 for a live source, or give the Mix speed back to it. The hold ends only when
        the player has really taken the Mix speed: if it would not, the hold stays and is tried again (the status
        tries, about once a second while a page is open)."""
        with self._speed_lock:
            if live:
                self._speed_held, self._speed_held_at = True, time.monotonic()
                try:
                    self._player_call(self.player.speed, 1)
                except ApiError:
                    pass                           # no player: it starts at 1 anyway
            elif self._speed_held:
                try:
                    self._player_call(self.player.speed, self.levels["speed"])
                except ApiError:
                    return
                self._speed_held = False

    def _live_path(self, path):
        """Whether what the player says it plays is a live source (NDI, the capture input, a saved stream)."""
        if not isinstance(path, str):
            return False
        if (self.capture is not None and path == self.capture.fifo) or (self.ndi is not None and path == self.ndi.fifo):
            return True
        return any(s.get("url") == path for s in self.settings.data.get("streams", []))

    # ---- NDI input (mctl/ndi.py, D62) ----
    def _need_ndi(self):
        if self.ndi is None:
            raise ApiError(404, "the NDI input is not available")
        if not self.registry.enabled("inputs-ndi"):
            raise ApiError(409, "turn on the NDI input in System first")

    def _stop_ndi(self):
        """Have the NDI helper let go of its source, unless its pipe is what the player plays: decided as
        _stop_capture decides, by what this side last loaded. Not under the NDI input's lock, which its play holds
        for the seconds the helper takes to connect (a clip must not wait for that): every caller has just loaded
        or cleared the player, which made any ticket older (_player_call) and any wish older (D71), so a play of a
        source that is half way finds itself overtaken at its own `ready` and lets go of the source itself."""
        if self.ndi is None or self._pipe_plays(self.ndi.fifo):
            return False
        return self.ndi.stop()

    NDI_PAD_GUEST = "this pad plays an NDI source; ask an operator to start it"

    def _ndi_pad_check(self, sid):
        """What can be said at once about a pad's NDI source, before anything is claimed or opened: the source is
        allowed, on the network now, and the one the pad was given. Returns its allowed row, or raises.

        The pad follows a NAME ON A MACHINE: the id is made of both (ndi.source_id), and the live row's name and
        machine are compared with the allowed row besides the id (the id is 48 bits of a hash). A sender of the same
        name on another machine is another source and is refused here, by name, so the operator sees why. Two senders
        under one id (one name twice on one machine) are refused: the box does not pick one. Opening a source that
        is not there would wait for seconds (Input.open); the list is asked first and answers at once."""
        from . import ndi as ndi_mod
        row = self._ndi_allowed(sid)
        if row is None:
            raise ApiError(409, "this pad's NDI source is not allowed any more (the owner removed it): choose a source for the pad again")
        rows, why = self.ndi.find()
        if why:
            raise ApiError(409, why)
        host = ndi_mod.host_of(row["from"])
        seen = [r for r in rows if r["id"] == sid]
        if not seen:
            other = sorted(ndi_mod.host_of(r["from"]) for r in rows if r["name"] == row["name"])
            if other:
                raise ApiError(409, "NDI source '%s' is announced from %s now, not from %s where this pad's source is%s: "
                               "the pad does not follow a name to another machine. If it is the same sender, choose it for the pad again"
                               % (row["name"], other[0], host, " (an address the owner gave)" if self._ndi_bound(row) else ""))
            raise ApiError(409, "NDI source '%s' is not on the network now" % row["name"])
        if len(seen) > 1 or seen[0].get("twins"):
            raise ApiError(409, "two senders announce '%s' from %s now: the node does not pick one" % (row["name"], host))
        if seen[0]["name"] != row["name"] or ndi_mod.host_of(seen[0]["from"]) != host:
            raise ApiError(409, "NDI source '%s' is not on the network now" % row["name"])
        return row

    def _play_ndi_pad(self, sid, device):
        """A pad that holds an NDI source (D62, 2026-10-11). A Guest is refused, as he is refused a stream (D80).
        Everyone else: the checks that answer at once, then the one road an NDI source has, play_ndi.

        MIDI, OSC and DMX must not wait while a source connects (seconds): their tap is answered "pending" and the
        source is opened on a thread of its own, through play_ndi all the same; what it refuses is kept for the
        pads (status: player.ndi_refused), as a shader pad's refusal is. A Room scene has its own thread and its
        own report, and waits."""
        if policy.is_guest(device):
            raise ApiError(403, self.NDI_PAD_GUEST)
        self._need_ndi()
        try:
            row = self._ndi_pad_check(sid)
        except ApiError as e:
            self._ndi_refused = {"id": sid, "message": e.message}
            raise

        def go():
            try:
                out = self.play_ndi({"ndi": sid})
            except ApiError as e:
                if e.message != self.NDI_OVERTAKEN:         # a later choice stood: nothing to say on the pad
                    self._ndi_refused = {"id": sid, "message": e.message}
                raise
            self._ndi_refused = None
            return out

        if isinstance(device, dict) and device.get("id") in CONTROLLERS and device.get("id") != "room":
            with self._ndi_job_lock:
                job = self._ndi_job
                if job is not None and job.is_alive():
                    raise ApiError(409, "an NDI source is connecting; press again in a moment")

                def run():
                    try:
                        go()
                    except ApiError as e:
                        self.log("nxlx-web: a pad's NDI source '%s' was not shown: %s" % (row["name"], e.message))
                    except Exception as e:
                        self.log("nxlx-web: a pad's NDI source: %s" % type(e).__name__)
                self._ndi_job = threading.Thread(target=run, name="ndi-pad", daemon=True)
                self._ndi_job.start()
            return {"playing": "ndi", "name": row["name"], "pending": True}
        return go()

    NDI_GONE = "that source is not on the network now"
    NDI_HELD = "the player did not let go of the NDI picture before; not starting another over it"
    NDI_OVERTAKEN = "something else was played while the source was connecting"

    def play_ndi(self, body, again=None):
        """{"ndi": "<id>"}: a source the helper found, by the id the helper gave it; never a name or an address.
        `again` is the entry being shown when the helper asks for it to be loaded again (a sender changed size):
        it is dropped if something else was played meanwhile.

        Over a picture a live source is cut to: no crossfade brings it in (as with the capture input and a stream, the
        player is told to read the pipe and any transition on its way is ended by _as_newest). From stopped with a
        timed transition it comes up from black from its first frame (D173 addendum, `_live_rise`). A clip that follows it
        may crossfade from it: the still is taken of whatever is on the screen (mctl/transitions.py), and where the
        player cannot copy the picture (seen on a Pi 4 with a still NDI source: NDI_NO_SNAPSHOT) the clip is cut to."""
        from . import ndi as ndi_mod
        self._need_ndi()
        sid = body.get("ndi")
        mark = self._level_mark()
        # From stopped with a timed transition it fades in from black (D173 addendum). Asked of the screen at the tap:
        # a switch from another source lets go of the pipe below, and that black is not "stopped" (a cut, as before).
        black = self._black_start() if again is None else None
        with self.ndi.lock:                # open, load and note as one step: a double tap cannot cross two sources
            if again is not None and self.ndi.current is not again:
                return {"playing": None}
            ticket = self.ndi.ticket()
            if again is None:
                self.ndi._stuck_once = False       # a press is a first time: its one "shown again" is its own
            # The tap: the newest wish from now on, as a clip's tap is (D71, transitions.claim). A clip tapped after
            # this, whose load may come later still (after its dip), is newer than this source: the source then
            # gives way at `ready` and is never loaded over the clip's way down.
            with self._player_lock():
                claim = getattr(self.player, "claim_screen", None)
                if claim:
                    claim()
                wish = self.transitions.claim()
            # The NDI pipe is one pipe for every source. If it is what plays (another source, or this one before a
            # change of size), the player is told to let go of it BEFORE the helper lets the new source's writer
            # through (below: open, release, handover): the helper does so only once it has seen the pipe without a
            # reader (Service._clear_pipe), and the player does not reliably let go by itself.
            # A source that is not on the network now is refused BEFORE the player lets go: what plays stays on
            # the screen (the helper would refuse it too, but only after the screen had gone black for it). One
            # short question; when the helper cannot say what is there, it is left to `open` to say why.
            rows, why = self.ndi.find()
            # (A press only. What the watch asks for is not on the screen as it is, and the list it would be
            # judged by may be a second old: the helper's own answer is the one to go by there.)
            if again is None and not why and isinstance(sid, str) and sid not in [r["id"] for r in rows]:
                raise ApiError(409, self.NDI_GONE)
            # A press on the sender the box takes its SOUND from is refused here too, before anything is touched:
            # asking the helper for it as a picture would take the picture that plays off the screen and close the
            # sound's connection (D87). The cost, accepted: a sender that has a picture as well cannot be shown
            # while it is the sound source; choose another sound source first.
            # That is the ONLY press refused up front. A sender the helper labelled "sound only" (it was asked for
            # a picture once and had sound and none) is asked again like any other: the label is advice, and a
            # picture sender that was merely slow that once must not be locked out by it (the review of #132, H1).
            if again is None and isinstance(sid, str) and self.ndi.sound_wanted() and sid == self.ndi.sound_from():
                name = ([r["name"] for r in rows if r["id"] == sid] or ["that source"])[0]
                raise ApiError(409, "%s is where this node's NDI sound comes from, so it is not shown as a picture (to show it, choose another sound source first); what plays was not touched" % name)
            # If the player does not confirm that it let go, no new writer is started over a reader that may still
            # be there. But the player is not left as it is either: the helper is told to close what it has (that
            # ends the old writer, and the end of the stream is what ends a player stuck opening or reading it),
            # and the player is asked once more. Only if it still holds the pipe is the press refused, with the
            # reason on the page; a source the watch asked for stays wanted and is tried again.
            # The order of a switch (2026-10-31, the gap of about 0.87 s measured on the node): the helper OPENS the new
            # source first (connects, waits for its first picture) while the picture before stays on the screen with
            # the pipe still held; then the player is told to let go of the pipe; then the helper is asked to HAND
            # OVER (it closes what it kept, sees the pipe without a reader, lets the new writer through). A press
            # that fails to open ends as it always did: the helper has closed everything, the player is told to let
            # go (the screen goes black), and the page says why. The old picture is never left frozen.
            release = getattr(self.player, "release_pipe", None)
            try:
                p = self.ndi.open(sid, split=True)
            except ndi_mod.NdiError as e:
                if release is not None:
                    release(self.ndi.fifo)          # the old picture goes, as it did before the new source was asked for
                raise ApiError(409, str(e))
            if release is not None and release(self.ndi.fifo) is False:
                self.ndi.let_go()                   # the picture before is closed at the helper; the new source waits
                if release(self.ndi.fifo) is False:
                    self.ndi.client_close()
                    had = self.ndi.current
                    if again is None and had:
                        # by hand, not ndi.stop: that would cancel the ticket of a press that came meanwhile
                        self.ndi.current, self.ndi.ended = None, {"name": had["name"], "message": self.NDI_HELD}
                    raise ApiError(409, self.NDI_HELD)
            try:
                self.ndi.handover(p)
            except ndi_mod.NdiError as e:
                raise ApiError(409, str(e))
            # Connecting takes seconds. If anything was played, cleared or stopped meanwhile (_player_call and
            # stop() both cancel the ticket; a clip's tap and _as_newest make a newer wish), that later choice
            # stands: the source is let go and the screen is not touched. The look at both and the loading are one
            # step under the player's lock (`ready` in _as_newest), the lock every change of what plays takes.
            failed = [None]
            dark = [None, None]              # (token, seconds) once the level was put to 0 for a rise from black (D173 addendum)
            # Matroska only when the owner wants sound AND the helper says the pipe carries it: what the helper
            # answers never widens, by itself, what the player will parse.
            with_sound = p.get("container") == "matroska" and self.ndi.sound_wanted()

            def ready():
                if not (self.ndi.still(ticket) and self.transitions.newest(wish) and (again is None or self.ndi.current is again)):
                    return False
                try:
                    self.ndi.check_pipe()
                except ndi_mod.NdiError as e:
                    failed[0] = ApiError(409, str(e))
                    return False
                self.ndi.current = {"id": p["id"], "name": p["name"]}
                self._ndi_loading.on = True      # this load must not cancel its own ticket (_player_call)
                if black is not None:            # the level to 0 at the load, under the player's lock (D173 addendum)
                    dark[0], dark[1] = self._darken(mark), black
                return True

            # The owner's delay of the sound against the picture (D87), for the stream with sound only, and only
            # when one is set: the player sets it for this load and takes it back with the load's other options.
            # It belongs to the two-sender mode alone (the review of #132, M3): a picture that plays its own
            # sender's sound has one clock for both and is never moved; the number is kept for when one sound
            # source is chosen again.
            delay = self.ndi.sound_delay() if (with_sound and self.ndi.sound_from()) else 0
            more = (delay / 1000.0,) if delay else ()
            try:
                loaded = self._as_newest("another play", self.player.play_pipe, self.ndi.fifo, p["width"], p["height"], p["fps"],
                                         "matroska" if with_sound else "uyvy422", *more, ready=ready) is not OVERTAKEN
            except ApiError as e:
                failed[0] = e
                loaded = False
            except BaseException:
                if dark[0] is not None:
                    self._level_back(dark[0])     # never left dark, whatever ended the load
                raise
            finally:
                self._ndi_loading.on = False
            if dark[0] is not None and (failed[0] is not None or not loaded):
                self._level_back(dark[0])         # never left dark for a source that did not start
            if failed[0] is not None:
                # the page keeps why, also when it was the watch that asked, and also for a first press (nothing
                # was "current" yet for stop to name)
                if not self.ndi.stop(reason=failed[0].message):
                    self.ndi.ended = {"name": p["name"], "message": failed[0].message}
                self.ndi.client_close()
                raise failed[0]
            if not loaded:
                self.ndi.client_close()
                if again is not None:
                    return {"playing": None}
                raise ApiError(409, self.NDI_OVERTAKEN)
        self._live_rise(dark[0], dark[1], mark)     # connecting took seconds: a Fade out made meanwhile stands
        self._started_playing(ndi=True)
        return {"playing": "ndi", "name": p["name"], "width": p["width"], "height": p["height"], "fps": p["fps"],
                "sound": bool(with_sound)}

    def ndi_tick(self):
        """About once a second (server.py): show the source again when the helper says it changed size or rate."""
        if self.ndi is None or not self.ndi.current or not self.registry.enabled("inputs-ndi"):
            return False
        cur = self.ndi.current
        gone = getattr(self.player, "pipe_restarted", None)
        return self.ndi.tick(lambda sid: self.play_ndi({"ndi": sid}, again=cur), loaded=lambda: self._pipe_plays(self.ndi.fifo),
                             restarted=(lambda: gone(self.ndi.fifo)) if gone is not None else None,
                             stuck=lambda: self._ndi_stuck(None))

    def _ndi_stuck(self, unknown=False):
        """Whether the player has the NDI pipe loaded and has not opened it (Player.pipe_stuck): True, False, or
        `unknown` when it cannot be said (too early, another player, no answer)."""
        ask = getattr(self.player, "pipe_stuck", None)
        if ask is None or self.ndi is None:
            return unknown
        try:
            said = ask(self.ndi.fifo)
        except PlayerError:
            return unknown
        return unknown if said is None else bool(said)

    def get_ndi(self, body, device, client):
        self._need_ndi()
        return self.ndi.status()

    def set_ndi(self, body, device, client):
        """Add or remove one address the helper also asks for sources (for networks where mDNS does not pass), or
        switch a source's sound on or off: {"action": "sound", "on": true}. A source that is on the screen is opened
        again by the helper's "changed", so the switch is heard (or not) within a second or two."""
        from . import ndi as ndi_mod
        self._need_ndi()
        action = body.get("action")
        if action not in ("add_address", "remove_address", "sound", "sound_from", "sound_delay", "forget", "add_group", "remove_group",
                          "add_discovery", "remove_discovery", "own_discovery"):
            raise bad("action must be add_address, remove_address, sound, sound_from, sound_delay, forget, add_group, remove_group, "
                      "add_discovery, remove_discovery or own_discovery")
        if action == "sound_from":
            # Where the sound of an NDI picture comes from (D87): {"id": "<id>"} is one sound source for the whole
            # box, played under every NDI picture; {"id": ""} is each picture's own sound. Either way sound is
            # switched on: choosing where it comes from is choosing to have it ("sound" with on false is "no
            # sound", and keeps the choice). The id is one the helper lists NOW, and it joins the allowed list as
            # a pad's source does: never a name, never an address.
            sid = body.get("id")
            if not isinstance(sid, str) or (sid and not re.fullmatch(r"[0-9a-f]{12}", sid)):
                raise bad("a sound source is chosen from the list, by its id; an empty id means each picture's own sound")
            seen = None
            if sid:
                rows, why = self.ndi.find()             # outside the settings' lock: it asks the helper
                seen = [r for r in rows if r["id"] == sid]
                if not seen:
                    raise ApiError(404, why or "that NDI source is not on the network now: the sound source is chosen from the list")
                if seen[0].get("twins"):
                    raise ApiError(409, "two senders announce '%s' from %s: the node cannot tell them apart, so it cannot take its sound from one"
                                   % (seen[0]["name"], ndi_mod.host_of(seen[0]["from"])))
            with self.settings.lock:
                rows = ndi_mod.saved_sources(self.settings.data.get("ndi"))
                if sid and sid not in [r["id"] for r in rows]:
                    if len(rows) >= ndi_mod.MAX_ALLOWED:
                        raise bad("at most %d NDI sources can be kept; remove one under 'Sources that pads may hold' first" % ndi_mod.MAX_ALLOWED)
                    rows = rows + [{"id": sid, "name": seen[0]["name"], "from": seen[0]["from"]}]
                self._ndi_write(sources=rows, sound=True, sound_from=sid)
                self.settings.save()
            self.log("nxlx-web: NDI sound comes from %s, by device %s (from %s)"
                     % ("'%s' at %s" % (seen[0]["name"], seen[0]["from"]) if sid else "each picture's own source", (device or {}).get("id"), client))
            self.ndi._wanted()
            self.ndi.sync()
            return self.ndi.status()
        if action == "sound_delay":
            # How far the sound is moved against the picture, by ear: two senders share no clock. It is the
            # player's setting for the NDI load (audio-delay); the helper's stream is not changed by it.
            ms = body.get("ms")
            low, high = ndi_mod.SOUND_DELAY_MS
            if isinstance(ms, bool) or not isinstance(ms, int) or not low <= ms <= high:
                raise bad("ms must be a whole number from %d to %d" % (low, high))
            with self.settings.lock:
                self._ndi_write(sound_delay_ms=ms)
                self.settings.save()
            self.ndi._wanted()
            self.ndi.sync()
            # Heard at once under a source that plays with sound: the player moves the sound of the stream it has.
            # Where it does not (bare frames, a clip, no player), the number waits for the next NDI load.
            move = getattr(self.player, "pipe_audio_delay", None)
            if move is not None and self.ndi.current and self.ndi.sound_wanted() and self.ndi.sound_from():
                try:
                    with self._player_lock():
                        move(self.ndi.fifo, ms / 1000.0)
                except PlayerError:
                    pass
            return self.ndi.status()
        if action == "own_discovery":
            # "Use this box's own discovery server" (D85): this box's input asks the server this box runs, at whatever
            # address that server has now. Kept as a switch, not as an address, so it follows the server.
            if not isinstance(body.get("on"), bool):
                raise bad("on must be true or false")
            with self.settings.lock:
                self._ndi_write(own_discovery=body["on"])
                self.settings.save()
            self.ndi._wanted()
            self.ndi.sync()
            return self.ndi.status()
        if action in ("add_discovery", "remove_discovery"):
            # NDI Discovery Servers this box asks (the Owner's). The library reads them from its own file when it
            # starts, so the helper starts again; a source on the screen ends and is started again by hand.
            with self.settings.lock:
                servers = ndi_mod.saved_discovery(self.settings.data.get("ndi"))
                try:
                    server = ndi_mod.clean_discovery(body.get("server"))
                except ndi_mod.NdiError as e:
                    raise bad(str(e))
                if action == "add_discovery":
                    if server in servers:
                        raise bad("that discovery server is already in the list")
                    if len(servers) >= ndi_mod.MAX_DISCOVERY:
                        raise bad("at most %d discovery servers" % ndi_mod.MAX_DISCOVERY)
                    servers.append(server)
                else:
                    if server not in servers:
                        raise ApiError(404, "no such discovery server")
                    servers.remove(server)
                self._ndi_write(discovery=servers)
                self.settings.save()
            self.log("nxlx-web: NDI discovery servers are now %s, by device %s (from %s)"
                     % (", ".join(servers) or "none", (device or {}).get("id"), client))
            self.ndi._wanted()
            self.ndi.sync()
            return self.ndi.status()
        if action in ("add_group", "remove_group"):
            # Which NDI groups this box looks in (the Owner's, as this whole route is). None means NDI's own default
            # group, "public". It decides what the box LOOKS for; it is not a password (NDI.md).
            with self.settings.lock:
                groups = ndi_mod.saved_groups(self.settings.data.get("ndi"))
                try:
                    group = ndi_mod.clean_group(body.get("group"))
                except ndi_mod.NdiError as e:
                    raise bad(str(e))
                if action == "add_group":
                    if group in groups:
                        raise bad("that group is already in the list")
                    if len(groups) >= ndi_mod.MAX_GROUPS:
                        raise bad("at most %d groups" % ndi_mod.MAX_GROUPS)
                    groups.append(group)
                else:
                    if group not in groups:
                        raise ApiError(404, "no such group")
                    groups.remove(group)
                self._ndi_write(groups=groups)
                self.settings.save()
            self.log("nxlx-web: NDI groups to look in are now %s, by device %s (from %s)"
                     % (", ".join(groups) or "NDI's default (public)", (device or {}).get("id"), client))
            self.ndi._wanted()
            self.ndi.sync()
            return self.ndi.status()
        if action == "sound":
            if not isinstance(body.get("on"), bool):
                raise bad("on must be true or false")
            with self.settings.lock:
                self._ndi_write(sound=body["on"])
                self.settings.save()
            self.ndi._wanted()                     # read again, so that what is sent next is the new choice
            self.ndi.sync()
            return self.ndi.status()
        if action == "forget":
            # Take a source off the allowed list (the Owner's, as this whole route is). Pads that hold it keep
            # their id and say, when pressed, that the source is not allowed any more: nothing plays by a leftover.
            with self.settings.lock:
                rows = ndi_mod.saved_sources(self.settings.data.get("ndi"))
                left = [r for r in rows if r["id"] != body.get("id")]
                if len(left) == len(rows):
                    raise ApiError(404, "no such allowed source")
                if body.get("id") == ndi_mod.saved_sound_from(self.settings.data.get("ndi")):
                    name = [r["name"] for r in rows if r["id"] == body.get("id")][0]
                    raise ApiError(409, "'%s' is where this node's NDI sound comes from; choose another sound source first, then remove it" % name)
                self._ndi_write(sources=left)
                self.settings.save()
            self.ndi._wanted()
            self.ndi.sync()
            return self.ndi.status()
        with self.settings.lock:
            items = ndi_mod.saved_addresses(self.settings.data.get("ndi"))[0]      # a hand-edited section of the wrong kind counts as empty
            try:
                address = ndi_mod.clean_address(body.get("address"))
                if action == "add_address":
                    if address in items:
                        raise bad("that address is already in the list")
                    if len(items) >= ndi_mod.MAX_ADDRESSES:
                        raise bad("at most %d addresses" % ndi_mod.MAX_ADDRESSES)
                    items.append(address)
                else:
                    if address not in items:
                        raise ApiError(404, "no such address")
                    items.remove(address)
            except ndi_mod.NdiError as e:
                raise bad(str(e))
            self._ndi_write(addresses=items)       # the choice about sound, if one was made, and the allowed sources stay
            self.settings.save()
        self.ndi.sync()
        return self.ndi.status()

    def _ndi_write(self, **changes):
        """Write the `ndi` section again with `changes`, keeping every other part of it that can be used: the
        addresses, the choice about sound if one was made, the allowed sources, the one sound source (for as long
        as it is an allowed source) and the sound's delay. The caller holds the settings' lock and saves. (Each
        writer used to write the keys it knew, which would have dropped the others.)"""
        from . import ndi as ndi_mod
        before = self.settings.data.get("ndi")
        new = {"addresses": ndi_mod.saved_addresses(before)[0]}
        if isinstance(before, dict) and isinstance(before.get("sound"), bool):
            new["sound"] = before["sound"]
        rows = ndi_mod.saved_sources(before)
        if rows:
            new["sources"] = rows
        groups = ndi_mod.saved_groups(before)
        if groups:
            new["groups"] = groups
        servers = ndi_mod.saved_discovery(before)
        if servers:
            new["discovery"] = servers
        new.update(changes)
        if isinstance(before, dict) and before.get("own_discovery") is True and "own_discovery" not in changes:
            new["own_discovery"] = True
        for key in ("groups", "discovery", "own_discovery"):
            if not new.get(key):
                new.pop(key, None)
        if not new.get("sources"):
            new.pop("sources", None)
        sound_from = changes["sound_from"] if "sound_from" in changes else ndi_mod.saved_sound_from(before)
        if sound_from and sound_from in [r["id"] for r in new.get("sources", [])]:
            new["sound_from"] = sound_from
        else:
            new.pop("sound_from", None)
        delay = changes["sound_delay_ms"] if "sound_delay_ms" in changes else ndi_mod.saved_sound_delay(before)
        if delay:
            new["sound_delay_ms"] = delay
        else:
            new.pop("sound_delay_ms", None)
        self.settings.data["ndi"] = new

    # ---- render nodes (mctl/render.py, D94): OSC cues out, the node's NDI picture back, and the way back ----
    def _render_nets(self, fresh=False):
        """The box's own networks for where a cue may go (D82's rule): read by OSC's manager when there is one (it keeps
        them for ten seconds), else here."""
        if getattr(self, "osc", None) is not None:
            return self.osc.local_nets(fresh=fresh)
        from . import oscfeedback
        return oscfeedback.local_nets(self._ip_json())

    def _render_nodes(self):
        from . import render as render_mod
        return render_mod.stored(self.settings.data.get("render"))

    def _render_node(self, nid):
        for n in self._render_nodes():
            if n["id"] == nid:
                return n
        raise ApiError(404, "no render node with that id (the owner may have removed it)")

    @staticmethod
    def _ago(t):
        return None if t is None else max(0, int(time.time() - t))

    def get_render(self, body, device, client):
        """The nodes and their health, for the Operator and the Owner. A node's host, port and the NDI sender's address
        are the Owner's (and a support session of his role) to see, as projectors' and streams' are (D80)."""
        from . import ndi as ndi_mod, render as render_mod
        nodes = self._render_nodes()
        ndi_on = self.ndi is not None and self.registry.enabled("inputs-ndi")
        rows, why = [], ""
        if not ndi_on:
            why = "the NDI input is off" if self.ndi is not None else "the NDI input is not available on this node"
        elif any(n["ndi"] for n in nodes):
            rows, why = self.ndi.find()
        here = {r["id"]: r for r in rows if not r.get("twins")}
        allowed = {r["id"]: r for r in ndi_mod.saved_sources(self.settings.data.get("ndi"))}
        with self.render.lock:
            showing = dict(self.render.showing) if self.render.showing else None
            back = dict(self.render.back) if self.render.back else None
        cur = (self.ndi.current or {}).get("id") if self.ndi is not None else None
        owner = isinstance(device, dict) and device.get("role") == "full" and not policy.held_to_legacy(device)
        out = []
        for n in nodes:
            src = allowed.get(n["ndi"]) if n["ndi"] else None
            seen = here.get(n["ndi"]) if src else None
            if not n["ndi"]:
                picture = "none"
            elif not ndi_on:
                picture = "off"
            elif src is None:
                picture = "not_allowed"
            elif why:
                picture = "unknown"
            elif seen and seen["name"] == src["name"] and ndi_mod.host_of(seen["from"]) == ndi_mod.host_of(src["from"]):
                picture = "here"
            else:
                picture = "away"
            health = self.render.health(n["id"])
            row = {"id": n["id"], "name": n["name"], "profile": n["profile"], "still": n["still"], "ndi": n["ndi"],
                   "ndi_name": src["name"] if src else "", "picture": picture,
                   "showing": bool(showing and showing["node"] == n["id"] and showing["confirmed"] and cur == n["ndi"]),
                   "last_sent_ago": self._ago(health["last_sent"]), "last_address": health["last_address"],
                   "error": health["error"], "error_ago": self._ago(health["error_at"])}
            if owner:
                row.update(host=n["host"], port=n["port"], ndi_from=src["from"] if src else "")
            out.append(row)
        if back:
            back["ago"] = self._ago(back.pop("at"))
        return {"nodes": out, "max": render_mod.MAX_NODES, "max_args": render_mod.MAX_ARGS, "types": list(render_mod.TYPES),
                "ndi": {"on": ndi_on, "why": why}, "back": back, "pending": bool(showing and not showing["confirmed"]),
                "reply": False, "sent_words": render_mod.SENT_WORDS, "profiles": render_mod.PROFILES,
                "still": {"default": render_mod.STILL_DEFAULT, "min": render_mod.STILL_MIN, "max": render_mod.STILL_MAX},
                "gone_seconds": render_mod.GONE_SECONDS}

    def set_render(self, body, device, client):
        """The Owner's (and, by D84, a support session of the Owner's role, held to the same rule of where): {"add": {"name",
        "host", "port", "ndi"?, "still"?}}, {"update": {"id", and what changes}}, {"remove": {"id"}}. An IPv4 host
        must be another device on one of the box's own networks now (D82's rule, the tunnel's network never); a
        `.local` name is checked for its form and looked up at every send. An NDI source is chosen by the id of one
        that is allowed already or one on the network now, which this makes allowed (as an NDI pad's, D62)."""
        from . import ndi as ndi_mod, oscfeedback, render as render_mod
        remote = self._remote_owner(device, client, "changing the render nodes")      # D84
        if not self._still_paired(device):
            raise ApiError(401, "this device is no longer paired")
        if len(body) != 1 or next(iter(body)) not in ("add", "update", "remove") or not isinstance(next(iter(body.values())), dict):
            raise bad("send add, update or remove, each with a node")
        verb, item = next(iter(body.items()))
        nodes = self._render_nodes()
        allow = None
        if verb == "remove":
            new_nodes = [n for n in nodes if n["id"] != item.get("id")]
            if len(new_nodes) == len(nodes):
                raise ApiError(404, "no render node with that id")
            name = [n["name"] for n in nodes if n["id"] == item.get("id")][0]
        else:
            if verb == "add":
                if len(nodes) >= render_mod.MAX_NODES:
                    raise bad("at most %d render nodes; remove one first" % render_mod.MAX_NODES)
                if item.get("id") not in (None, ""):
                    raise bad("a new render node is given its id by the node")
                old, cand = None, dict(item)
            else:
                old = self._render_node(item.get("id"))
                if set(item) - {"id", "name", "host", "port", "ndi", "still"}:
                    raise bad("a render node is a name, a host, a port, an NDI source and a still time")
                cand = dict(old, **item)
            try:
                node = render_mod.node_form(cand, new_id=old is None)
            except render_mod.RenderError as e:
                raise bad(str(e))
            name = node["name"]
            if render_mod.is_ipv4_text(node["host"]) and (old is None or old["host"] != node["host"]):
                nets = self._render_nets(fresh=True)
                if not nets:
                    raise ApiError(409, "the node's own network addresses could not be read; try again in a moment")
                why = self.render.why_not(node["host"], nets)
                if why:
                    raise bad("%s is %s" % (node["host"], oscfeedback.WHY_ADD if why == oscfeedback.WHY_NETWORK else why))
            if any((n["host"], n["port"]) == (node["host"], node["port"]) for n in nodes if n["id"] != node["id"]):
                raise bad("%s port %d is in the list already" % (node["host"], node["port"]))
            if node["ndi"] and (old is None or old["ndi"] != node["ndi"]) and self._ndi_allowed(node["ndi"]) is None:
                self._need_ndi()
                rows, why = self.ndi.find()             # outside the settings' lock: it asks the helper
                seen = [r for r in rows if r["id"] == node["ndi"]]
                if not seen:
                    raise ApiError(404, why or "that NDI source is not on the network now: a node's picture is chosen from the list")
                if seen[0].get("twins"):
                    raise ApiError(409, "two senders announce '%s' from %s: the node cannot tell them apart"
                                   % (seen[0]["name"], ndi_mod.host_of(seen[0]["from"])))
                allow = {"id": node["ndi"], "name": seen[0]["name"], "from": seen[0]["from"]}
            new_nodes = nodes + [node] if old is None else [node if n["id"] == node["id"] else n for n in nodes]
        with self.settings.lock:
            if allow is not None and self._ndi_allowed(allow["id"]) is None:
                rows = ndi_mod.saved_sources(self.settings.data.get("ndi"))
                if len(rows) >= ndi_mod.MAX_ALLOWED:
                    raise bad("at most %d NDI sources can be kept; the owner removes one under NDI input" % ndi_mod.MAX_ALLOWED)
                self._ndi_write(sources=rows + [allow])
            self.settings.data["render"] = {"nodes": new_nodes}
            self.settings.save()
        if allow is not None and self.ndi is not None:
            self.ndi._wanted()
            self.ndi.sync()
        self.render.forget({n["id"] for n in new_nodes})
        said = {"add": "added", "update": "changed", "remove": "removed"}[verb]
        self.log("nxlx-web: render node '%s' %s by device %s (%s) from %s; %d node(s)"
                 % (name, said, device["id"], device["name"], client, len(new_nodes)))
        if remote:
            self.support.note(device, "changed the render nodes", detail="%s a node; %d node(s)" % (said, len(new_nodes)))
        return self.get_render({}, device, client)

    def render_cue(self, body, device, client):
        """{"node", "address"?, "args"?, "show"?}: one cue by hand, the panel's Send. The Operator's (D94)."""
        from . import render as render_mod
        try:
            cue = render_mod.cue_form(body)
        except render_mod.RenderError as e:
            raise bad(str(e))
        return self.render_fire(cue, device)

    def render_fire(self, cue, device):
        """Send a cue (checked by render.cue_form) and, if it asks, show the node's NDI picture through the one road an
        NDI source has (_play_ndi_pad: its checks, play_ndi, a controller's press on a thread of its own). A cue that
        shows a picture is checked for the picture BEFORE anything is sent: a refusal sends nothing. What played
        before is kept for the way back (render_tick)."""
        from . import render as render_mod
        node = self._render_node(cue["node"])
        controller = isinstance(device, dict) and device.get("id") in CONTROLLERS
        out = {"node": node["name"], "sent": False, "shown": False, "reply": False, "words": render_mod.SENT_WORDS}
        if cue["show"]:
            if not node["ndi"]:
                raise ApiError(409, "%s has no NDI picture chosen; nothing was sent" % node["name"])
            self._need_ndi()
            try:
                self._ndi_pad_check(node["ndi"])
            except ApiError as e:
                raise ApiError(e.status, "%s; nothing was sent" % e.message)
        if cue["address"]:
            try:
                out.update(self.render.send(node, cue["address"], cue["args"],
                                            wait=render_mod.RESOLVE_QUICK if controller else render_mod.RESOLVE_SECONDS))
            except render_mod.RenderError as e:
                raise ApiError(e.status, str(e))
        if cue["show"]:
            self.render.begin_show(node, node["ndi"], self._render_before(node["ndi"]))
            try:
                shown = self._play_ndi_pad(node["ndi"], device)
            except ApiError as e:
                self.render.end_show()
                raise ApiError(e.status, ("the cue was sent; the picture was not shown: %s" % e.message) if out["sent"] else e.message)
            out.update(shown=True, playing="ndi", name=shown.get("name"), pending=bool(shown.get("pending")))
        return out

    def _render_before(self, sid):
        """What plays now, as what the way back can put up again: clips or a list from the media folder (in mpv's own
        order, from the one that plays), a shader, Vibes, another NDI source, a saved stream; else {"kind": "none"}."""
        try:
            st = self.player.status()
        except Exception:
            return {"kind": "none"}
        if not st.get("running"):
            return {"kind": "none"}
        path = st.get("path")
        if self.vibes.running:
            return {"kind": "vibes", "set": self.vibes.set_id}
        if self.shaders.is_carrier(path):
            on = self.shaders.on_screen()
            return {"kind": "shader", "id": on["id"], "preset": on.get("preset")} if on else {"kind": "none"}
        if self.ndi is not None and path == self.ndi.fifo:
            cur = (self.ndi.current or {}).get("id")
            return {"kind": "ndi", "id": cur} if cur and cur != sid else {"kind": "none"}
        for s in self.settings.data.get("streams", []):
            if s.get("url") == path:
                return {"kind": "stream", "id": s["id"]}
        if not isinstance(path, str) or "://" in path or self.is_test_pattern(path):
            return {"kind": "none"}
        files = None
        listed = getattr(self.player, "playlist_files", None)
        if listed is not None:
            try:
                files = listed()
            except Exception:
                files = None
        media = os.path.realpath(self.media_dir)
        keep = []
        for f in (files or [path]):
            try:
                if isinstance(f, str) and os.path.realpath(f).startswith(media + os.sep) and os.path.isfile(f):
                    keep.append(f)
            except (OSError, ValueError):
                continue
        if not keep:
            return {"kind": "none"}
        loop = (st.get("loop_file") or "no") != "no" or (st.get("loop_playlist") or "no") != "no"
        return {"kind": "clips", "paths": keep[:500], "pos": keep.index(path) if path in keep else 0, "loop": bool(loop)}

    def _render_back(self, before):
        """Put back what played before a node's picture (D94). Returns the words for the page and the journal. Never
        raises: what cannot be put back is said, and the box stops as Stop does."""
        kind = (before or {}).get("kind")
        try:
            if kind == "clips":
                paths = [p for p in before["paths"] if os.path.isfile(p)]
                if paths:
                    pos = min(max(0, int(before.get("pos") or 0)), len(paths) - 1)
                    order = paths[pos:] + paths[:pos] if before.get("loop") else paths[pos:]
                    self._start_list(order, "loop" if before.get("loop") else "stop", False)
                    return "back to %s%s" % (os.path.basename(order[0]), " and the list after it" if len(order) > 1 else "")
            elif kind == "shader":
                self.shaders.play(before["id"], preset=before.get("preset"))
                return "back to the shader %s" % before["id"][:-3]
            elif kind == "vibes":
                self.vibes.start(before.get("set"))
                return "back to Vibes"
            elif kind == "ndi":
                self.play_ndi({"ndi": before["id"]})
                return "back to the NDI source that played before"
            elif kind == "stream":
                self.play_stream({"stream": before["id"]})
                return "back to the stream that played before"
        except Exception as e:
            self.log("nxlx-web: render bridge: what played before could not be put back (%s)" % (getattr(e, "message", None) or type(e).__name__))
            kind = "failed"
        try:
            self.control({"action": "stop"}, None, "render")
        except Exception:
            pass
        return "stopped: what played before could not be put back" if kind not in (None, "none") else "stopped: nothing played before the cue"

    def render_tick(self):
        """About once a second (server.py, beside ndi_tick): the way back of D94. A node's picture that a cue put on the
        screen and that went (the helper says the connection dropped, the source is not announced any more, the
        picture stood still past the node's still time, the helper does not answer, or the picture ended by itself)
        for GONE_SECONDS is replaced by what played before the cue, said once in the journal and on the page.
        Anything chosen after the cue (a tap, a scene, a Stop: every one moves the wishes' count) stands."""
        from . import ndi as ndi_mod, render as render_mod
        with self.render.lock:
            show = dict(self.render.showing) if self.render.showing else None
        if show is None:
            return False
        now = self.render._clock()
        cur = (self.ndi.current or {}).get("id") if self.ndi is not None else None
        gen = self.transitions.generation()
        if not show["confirmed"]:
            if cur == show["sid"]:
                self._render_mark(show, confirmed=True, gen=gen)
            elif now - show["at"] >= render_mod.SHOW_SECONDS:
                self.render.end_show()      # the press never reached the screen: nothing to go back from
            return False
        if cur != show["sid"]:
            if gen != show["gen"]:
                self.render.end_show()      # something newer took the screen: it stands
                return False
            ended = (getattr(self.ndi, "ended", None) or {}).get("message") if self.ndi is not None else ""
            return self._render_fall(show, "the node's picture ended (%s)" % ended if ended else "the node's picture ended")
        self._render_mark(show, gen=gen)    # a picture the watch showed again (a change of size) is still the cue's
        gone, still_since = "", None
        try:
            st = self.ndi.client.status()
        except Exception:
            st = {}
        if st.get("ok") is not True:
            gone = "the NDI helper does not answer"
        else:
            p = ndi_mod._playing(st.get("playing"))
            if show["sid"] not in [r["id"] for r in self.ndi._rows(st)]:
                gone = "the node's NDI source is not on the network any more"
            elif p is not None and p["id"] == show["sid"] and p["state"] == "waiting":
                gone = "the node's NDI connection dropped"
            elif p is not None and p["id"] == show["sid"] and p["state"] == "still" and show["still"]:
                still_since = show.get("still_since") or now
                if now - still_since >= show["still"]:
                    gone = "the node's picture stood still for %d seconds" % show["still"]
        if not gone:
            self._render_mark(show, gone_since=None, still_since=still_since)
            return False
        if show["gone_since"] is None:
            self._render_mark(show, gone_since=now, still_since=still_since)
            return False
        if now - show["gone_since"] < render_mod.GONE_SECONDS:
            return False
        return self._render_fall(show, gone)

    def _render_mark(self, show, **fields):
        with self.render.lock:
            had = self.render.showing
            if had is not None and had["at"] == show["at"] and had["node"] == show["node"]:
                had.update(fields)

    def _render_fall(self, show, why):
        """Once per picture: the record is taken first, so a second tick finds nothing to do."""
        with self.render.lock:
            had = self.render.showing
            if had is None or had["at"] != show["at"] or had["node"] != show["node"]:
                return False
            self.render.showing = None
        to = self._render_back(show["before"])
        with self.render.lock:
            self.render.back = {"at": time.time(), "node": show["name"], "why": why, "to": to}
        self.log("nxlx-web: render node '%s': %s; %s" % (show["name"], why, to))
        return True

    # ---- the NDI discovery server on this box (mctl/ndiscovery.py, D85): the Owner's, and never through remote support ----
    def _need_ndisc(self):
        if self.ndisc is None:
            raise ApiError(404, "the NDI discovery server is not available")

    def get_ndisc(self, body, device, client):
        """The page: set up or not, the program in place or not, which network and port, what is listening now and
        what to tell senders and receivers. Answered with the module off too, so the page can say what to do first."""
        self._need_ndisc()
        out = self.ndisc.status()
        out["module"] = self.registry.enabled("ndi-discovery")
        section = self.settings.data.get("ndi")
        out["own"] = isinstance(section, dict) and section.get("own_discovery") is True      # this box's own input uses it
        return out

    def set_ndisc(self, body, device, client):
        """{"network": "wired" | "wifi" | "all", "port": n}: which of the box's networks the server listens on, and
        the port. The address is found again at every look (DHCP), and the server is started again on a new one."""
        from . import ndiscovery, ndi as ndi_mod
        self._need_ndisc()
        with self.settings.lock:
            new = dict(ndiscovery.saved(self.settings.data.get("ndi_discovery")))
            for key in ("network", "port"):
                if key in body:
                    new[key] = body[key]
            if set(body) - {"network", "port"}:
                raise bad("only network and port can be set")
            try:
                new = ndiscovery.validate_saved(new)
            except ndi_mod.NdiError as e:
                raise bad(str(e))
            self.settings.data["ndi_discovery"] = new
            self.settings.save()
        self.log("nxlx-web: the NDI discovery server is set to %s, port %d, by device %s (from %s)"
                 % (new["network"], new["port"], (device or {}).get("id"), client))
        self.ndisc.sync()
        if self.ndi is not None:
            self.ndi.sync()
        return self.get_ndisc({}, device, client)

    def ndisc_tick(self):
        """Every few seconds (server.py): the chosen network's address may have changed; the server follows it, and
        so does this box's own input when it is set to use the box's own server."""
        if self.ndisc is None:
            return False
        changed = self.ndisc.tick()
        if changed and self.ndi is not None and self.registry.enabled("inputs-ndi"):
            self.ndi.sync()
        return changed

    def _own_discovery(self):
        """This box's own server as "address:port" for this box's own NDI input, or None (ndi.Input asks)."""
        return self.ndisc.own_server() if self.ndisc is not None else None

    def play_capture(self, body):
        """{"capture": {"device": "video0", "mode": "720p30"}}: a live input, read by a separate helper process."""
        from . import capture as capture_mod
        if self.capture is None:
            raise ApiError(404, "live inputs are not available")
        spec = body.get("capture")
        if not isinstance(spec, dict):
            raise bad("capture must be an object")
        mode = spec.get("mode", "720p30")
        mark = self._level_mark()
        black = self._black_start()          # from stopped with a timed transition: it fades in from black (D173 addendum)
        with self.capture.lock:            # prepare, load and start as one step: a double tap cannot leak a helper
            try:
                w, h, fps = self.capture.prepare(spec.get("device"), mode)
            except capture_mod.CaptureError as e:
                raise bad(str(e))
            token = self._darken(mark) if black is not None else None
            try:
                try:
                    self._as_newest("another play", self.player.play_pipe, self.capture.fifo, w, h, fps)
                except ApiError:
                    self.capture.stop()
                    raise
                try:
                    self.capture.start(spec["device"], mode)
                except capture_mod.CaptureError as e:
                    raise ApiError(409, str(e))
            except BaseException:
                if token is not None:
                    self._level_back(token)     # never left dark for a live input that did not start
                raise
        self._live_rise(token, black, mark)  # the helper's start takes a second or more: a Fade out made meanwhile stands
        self._started_playing(capture=True)
        return {"playing": "capture", "device": spec["device"], "mode": mode}

    def _stop_capture(self):
        """Stop the live input's helper, unless the live input is what the player plays. Whoever has just put
        something else on the screen (a clip, a list, a generator, a Stop) calls this afterwards. It is decided by
        what plays now, under the lock a live input is started under from its first step to its helper's start: so
        a live input that somebody started in the same moment is either not begun (and what plays is not its pipe)
        or complete (and its helper is left alone), never half. Before, the helper was stopped whatever played: a
        Stop or a clip that met the start of a live input could leave the pipe playing with nothing writing into it
        (older than the transitions; found by the stress test)."""
        if self.capture is not None:
            with self.capture.lock:
                # What plays is what this side last loaded (Player.pipe_playing, set and cleared under the player's
                # lock with each load), not what the player says its path is: that changes a moment after a load,
                # and the wait for it gives up after three seconds without a word.
                if not self._pipe_plays(self.capture.fifo):
                    self.capture.stop()

    def _pipe_plays(self, fifo):
        """Whether `fifo` is the pipe the player last loaded (Player.pipe_is; a player without it: whether any pipe
        is). The capture input and the NDI input each have their own, so the one's helper is not left running
        because the other's pipe is what plays."""
        pipe_is = getattr(self.player, "pipe_is", None)
        if pipe_is is not None:
            return bool(pipe_is(fifo))
        return bool(getattr(self.player, "pipe_playing", False))

    def get_inputs(self, body, device, client):
        if self.capture is None:
            return {"running": False, "current": None, "devices": [], "modes": []}
        return self.capture.status()

    def ensure_audio(self):
        """Keep the player on the right sound output while the choice is Automatic or the saved output is missing:
        a screen switched on after the Pi booted, or a USB sound device plugged in late, must not leave the sound on the
        headphone jack until the player restarts. Cheap (one property read); does nothing when already right."""
        try:
            names = {d["name"] for d in self._audio_devices()}
            chosen = self.settings.data["audio"]["device"]
            target = chosen if chosen != "auto" and chosen in names else self._auto_audio(names)
            if self.player.ipc.request("get_property", "audio-device") != target:
                self.player.ipc.request("set_property", "audio-device", target)
            return target
        except (ApiError, PlayerError):
            return None

    def apply_audio(self, screens=_UNREAD):
        """Point the player at the chosen output. Called when the setting changes and whenever the player restarts."""
        names = {d["name"] for d in self._audio_devices()}
        chosen = self.settings.data["audio"]["device"]
        target = chosen if chosen != "auto" and chosen in names else self._auto_audio(names, screens)
        self._player_call(self.player.ipc.request, "set_property", "audio-device", target)
        return target

    def get_audio(self, body, device, client, screens=_UNREAD):
        devices = self._audio_devices()
        names = {d["name"] for d in devices}
        if screens is self._UNREAD:         # one read of the PC's HDMI screens for the answer and its note
            screens = None if self._is_pi() else self._pc_screens()
        conns = hardware.drm_connectors()          # one read for the pick and the names
        automatic_is = self._auto_audio(names, screens, conns)
        chosen = self.settings.data["audio"]["device"]
        # `devices` is mpv's whole list; `outputs` is the panel's, one per real output with a plain name (D154)
        connected = [c["connector"] for c in conns if c.get("status") == "connected"]
        listing = hardware.sound_outputs(devices, connected, screens, chosen, automatic_is)
        return {"device": chosen, "devices": devices, "automatic_is": automatic_is,
                "automatic_note": self._automatic_note(automatic_is, screens), "outputs": listing["outputs"],
                "device_label": listing["device_label"], "automatic_label": listing["automatic_label"]}

    def set_audio(self, body, device, client):
        chosen = body.get("device")
        names = {d["name"] for d in self._audio_devices()}
        if not isinstance(chosen, str) or (chosen != "auto" and chosen not in names):
            raise bad("choose one of the listed sound outputs")
        with self.settings.lock:
            self.settings.data["audio"]["device"] = chosen
            self.settings.save()
        screens = None if self._is_pi() else self._pc_screens()        # one read for the change and the answer
        target = self.apply_audio(screens)
        return dict(self.get_audio({}, device, client, screens), in_use=target)

    # --- autostart -----------------------------------------------------
    def get_autostart(self, body, device, client):
        if self.autostart is None:
            raise ApiError(404, "autostart is not available")
        return self.autostart.status()

    def set_autostart(self, body, device, client):
        from . import autostart as autostart_mod   # imported here: autostart itself imports this module
        if self.autostart is None:
            raise ApiError(404, "autostart is not available")
        with self.settings.lock:
            try:
                new = autostart_mod.validate(body, self.settings.data["autostart"])
            except autostart_mod.AutostartError as e:
                raise bad(str(e))
            if new["mode"] == "pad":           # a pad that exists and has a clip or a shader, or it would fail at every start
                banks = self.settings.data["pads"]["banks"]
                b, i = new["pad"]
                if not (b < len(banks) and i < len(banks[b]["pads"]) and (banks[b]["pads"][i].get("file") or self.pad_shader(banks[b]["pads"][i]))):
                    raise bad("choose a pad that has a clip or a shader")
            self.settings.data["autostart"] = new
            self.settings.save()
        return self.autostart.status()

    def test_autostart(self, body, device, client):
        """Run it now (what a reboot would do), to check it without restarting the box."""
        if self.autostart is None:
            raise ApiError(404, "autostart is not available")
        message = self.autostart.run_now()
        return dict(self.autostart.status(), message=message)

    # --- join codes and access on the display --------------------------------
    # These four routes answer a presenter (live) too, for ONE thing: the guest (view) code, to make, see, show on
    # the room screen and end (D48). So the role is checked again here, per action: the route's minimum role says
    # only who may ask at all. Everything a presenter is not given is refused with 403, never quietly narrowed.
    PRESENTER_ITEMS = ("view",)       # what a presenter may put on the room screen, and take off it

    def _access_state(self, device=None):
        """For a full-access device, everything. For a presenter: the guest code only (the presenter code would be
        a way to hand out presenter access), and of the room screen only whether the guest code is on it and
        whether something else is ("other"), never what."""
        codes = self.auth.list_joins()
        screen = self.pinscreen.status() if self.pinscreen else {"showing": False, "items": [], "seconds_left": 0}
        if not Auth.allows(device, "full"):
            codes = [c for c in codes if c["role"] == "view"]
            mine = [i for i in screen["items"] if i in self.PRESENTER_ITEMS]
            screen = {"showing": bool(mine), "items": mine, "seconds_left": screen["seconds_left"] if mine else 0,
                      "other": any(i not in self.PRESENTER_ITEMS and i != "address" for i in screen["items"])}
        out = {"codes": codes, "screen": screen, "screen_available": self.pinscreen is not None}
        if Auth.allows(device, "full"):       # the code a MIDI controller can put on the display (D61): never its digits
            out["controller"] = self.controller_codes.state()
            out["ask"] = {"enabled": self.asks.enabled(), "paused": self.asks.paused_for(), "held": self.asks.held_for()}       # the switch for Ask to join (D176)
        return out

    def set_controller_code(self, body, device, client):
        """Full access only, and (like every /api/access route) never through the support tunnel.
        {"enabled"?: bool, "owner"?: bool}: may a hold on a MIDI controller put a one-time presenter code on the
        display, and may it put a full-access code there. {"cancel": true}: end the code that is on the display.
        There is no way to MAKE such a code here: only a controller on the box does that (controllercode.py)."""
        from . import controllercode as controllercode_mod
        if body.get("cancel") is True and len(body) == 1:
            if not self.controller_codes.cancel():
                raise ApiError(409, "no code from a controller is on the display")   # not 404: a page that asks a moment late is not looking for a missing thing
            self.log("nxlx-web: controller code: ended by device %s (from %s)" % (device.get("id"), client))
            return self._access_state(device)
        if not body or any(k not in ("enabled", "owner", "join") for k in body):
            raise bad("send enabled and/or owner (true or false), join (view or live), or cancel: true")
        with self.settings.lock:
            current = self.settings.data.get("controller_code")
            current = dict(current) if isinstance(current, dict) else {}
            try:
                new = controllercode_mod.validate(body, current)
            except controllercode_mod.ControllerCodeError as e:
                raise bad(str(e))
            if not self._still_paired(device):
                raise ApiError(401, "this device is no longer paired")
            self.settings.data["controller_code"] = new
            try:
                self.settings.save()
            except OSError as e:
                self.settings.data["controller_code"] = current      # memory and disk must not disagree
                raise ApiError(500, "could not save: %s" % (e.strerror or e))
        self.controller_codes.switched()         # outside the settings lock: a code the new setting does not allow goes
        self.log("nxlx-web: controller code: set to %s%s, the join code pairs %s, by device %s (from %s)"
                 % ("on" if new["enabled"] else "off", ", full access codes allowed" if new["owner"] else "",
                    "an operator" if new.get("join") == "live" else "a guest", device.get("id"), client))
        return self._access_state(device)

    def get_access(self, body, device, client):
        return self._access_state(device)

    def make_join_code(self, body, device, client):
        """{"role": "view" | "live", "minutes"?, "uses"?}. A presenter: "view" only, minutes one of
        auth.PRESENTER_JOIN_MINUTES, at most auth.PRESENTER_JOIN_MAX_USES uses, and {"replace": true} to put a new
        code in the place of an active one (409 without it, so a code someone is using is never ended by accident)."""
        full = Auth.allows(device, "full")
        role, minutes, uses = body.get("role"), body.get("minutes", auth_mod.JOIN_DEFAULT_MINUTES), body.get("uses", auth_mod.JOIN_DEFAULT_USES)
        if not full:
            if role != "view":
                raise ApiError(403, "an operator can make a guest code only (owner access needed)")
            if type(minutes) is not int or minutes not in auth_mod.PRESENTER_JOIN_MINUTES:      # the type first: 15.0 == 15
                raise bad("minutes must be one of %s" % ", ".join(str(m) for m in auth_mod.PRESENTER_JOIN_MINUTES))
            if type(uses) is not int or not 1 <= uses <= auth_mod.PRESENTER_JOIN_MAX_USES:
                raise bad("uses must be a whole number from 1 to %d" % auth_mod.PRESENTER_JOIN_MAX_USES)
        old = next((j for j in self.auth.list_joins() if j["role"] == role), None)       # for the log line only
        try:        # `check`: a device removed while this request was on its way changes nothing (the active code stays)
            code = self.auth.create_join(role, minutes, uses, by="owner" if full else "presenter",
                                         replace=full or body.get("replace") is True, check=lambda: self._still_paired(device))
        except auth_mod.NotPaired as e:
            raise ApiError(401, str(e))
        except auth_mod.JoinExists:
            raise ApiError(409, "a guest code is already active; ending it means nobody else can join with it")
        except auth_mod.JoinLimit as e:
            raise ApiError(429, str(e), e.retry_after)
        except AuthError as e:
            raise bad(str(e))
        if not self._still_paired(device):
            self.auth.cancel_join(code)
            raise ApiError(401, "this device is no longer paired")
        if not full:
            self.log("nxlx-web: guest code made by operator device %s (from %s), %d minutes, %d uses%s"
                     % (device.get("id"), client, minutes, uses,
                        ", in the place of the one the %s made" % old["by"] if old else ""))
        return self._access_state(device)

    def cancel_join_code(self, body, device, client):
        """{"code": "123456"}, {"role": "view" | "live"} or {"all": true}. A presenter: {"role": "view"} only. It
        cannot name a code by its digits, so it cannot use this to test guesses at the presenter code."""
        if not Auth.allows(device, "full"):
            if body.get("role") != "view" or "code" in body or "all" in body:
                raise ApiError(403, "an operator can end the guest code only (owner access needed)")
            if not self.auth.cancel_join_role("view"):
                raise ApiError(404, "no such code")
            if self.pinscreen is not None:
                self.pinscreen.hide(only=self.PRESENTER_ITEMS)      # a code that is gone is not left on the room screen
            self.log("nxlx-web: guest code ended by operator device %s (from %s)" % (device.get("id"), client))
            return self._access_state(device)
        if body.get("all") is True:
            self.auth.cancel_join(None)
        elif body.get("role") in auth_mod.JOIN_ROLES and "code" not in body:
            if not self.auth.cancel_join_role(body["role"]):
                raise ApiError(404, "no such code")
        elif not isinstance(body.get("code"), str) or not self.auth.cancel_join(body["code"]):
            raise ApiError(404, "no such code")
        return self._access_state(device)

    def access_qr(self, target, origin, device=None):
        """An SVG QR code for the panel address ("panel", no access in it) or for a live join code ("view", "live").
        The address comes from the Host the browser used, so the code works from the same network as the viewer.
        With `device` (the server passes it): a presenter gets "panel" and "view"; "live" needs full access."""
        from . import qr as qr_mod
        if device is not None and target not in ("panel", "view"):
            self.require(device, "full")
        if not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]{1,100}", origin or ""):
            raise bad("unknown address")
        base = "http://%s/" % origin
        if target == "panel":
            text = base
        elif target in ("view", "live"):
            codes = {j["role"]: j["code"] for j in self.auth.list_joins()}
            if target not in codes:
                raise ApiError(404, "make a %s code first" % ("guest" if target == "view" else "operator"))
            text = "%s#code=%s" % (base, codes[target])
        else:
            raise bad("unknown QR code")
        return qr_mod.svg(qr_mod.encode(text)).encode()

    def show_access(self, body, device, client):
        """Put the PIN and/or the guest and presenter codes on the display for a while, or take them off.
        A presenter: {"show": true, "items": ["view"], "seconds"?} and {"show": false}, which takes only the guest
        code off. What is drawn is fixed words, the code's digits and the box's address, each through the display's
        character whitelist (pinscreen.clean); nothing in the request is drawn, so this cannot put text on the
        display. While a full-access device has the PIN or the presenter code on the display, a presenter's show
        is refused (409): it would otherwise replace them, or keep them up for longer."""
        from . import pinscreen as pinscreen_mod
        if self.pinscreen is None:
            raise ApiError(404, "the on-screen display is not available")
        full = Auth.allows(device, "full")
        only = None if full else self.PRESENTER_ITEMS
        show = body.get("show")
        if not isinstance(show, bool):
            raise bad("show must be true or false")
        if not show:
            self.pinscreen.hide(only=only)
            if not full:
                self.log("nxlx-web: guest code taken off the room screen by operator device %s (from %s)" % (device.get("id"), client))
            return self._access_state(device)
        made = []           # the codes this very call made, to take back if the device turns out to be gone
        try:
            self.pinscreen.show(body.get("items"), body.get("seconds", 60), by="owner" if full else "presenter", only=only,
                                made=made, check=lambda: self._still_paired(device))
        except auth_mod.NotPaired as e:
            raise ApiError(401, str(e))
        except PermissionError as e:
            raise ApiError(403, "%s (full access needed)" % e)
        except pinscreen_mod.Busy as e:
            raise ApiError(409, str(e))
        except auth_mod.JoinLimit as e:
            raise ApiError(429, str(e), e.retry_after)
        except (ValueError, AuthError) as e:
            raise bad(str(e))
        if not self._still_paired(device):
            for code in made:
                self.auth.cancel_join(code)
            self.pinscreen.hide(only=only)
            raise ApiError(401, "this device is no longer paired")
        if not full:
            self.log("nxlx-web: guest code put on the room screen for %d s by operator device %s (from %s)%s"
                     % (body.get("seconds", 60), device.get("id"), client, "; a guest code was made for it" if made else ""))
        return self._access_state(device)

    # --- DMX and MIDI input --------------------------------------------
    def _need_control(self, module, manager):
        if manager is None or not self.registry.enabled(module):
            raise ApiError(409, "turn on the %s module in System first" % ("DMX" if module == "control-dmx" else "MIDI"))

    def _set_control(self, key, module, manager, validate, error_type, body):
        self._need_control(module, manager)
        with self._control_lock:      # one change at a time; the settings lock is NOT held while a receiver starts or stops,
            with self.settings.lock:  # because stopping joins threads that may need that lock
                current = self.settings.data["control"][key]
                try:
                    new = validate(body, current)
                except error_type as e:
                    raise bad(str(e))
                self.settings.data["control"][key] = new
            try:
                manager.apply()
            except Exception as e:
                with self.settings.lock:
                    self.settings.data["control"][key] = current   # keep the last working configuration
                try:
                    manager.apply()
                except Exception:
                    pass
                raise ApiError(409, str(e))
            with self.settings.lock:
                self.settings.save()
            return manager.status()

    def get_dmx(self, body, device, client):
        self._need_control("control-dmx", self.dmx)
        return self.dmx.status()

    def set_dmx(self, body, device, client):
        return self._set_control("dmx", "control-dmx", self.dmx, dmx_mod.validate, dmx_mod.DmxError, body)

    def get_midi(self, body, device, client):
        self._need_control("control-midi", self.midi)
        return self.midi.status()

    @staticmethod
    def _owner_action(name):
        """A MIDI action only an Owner may put on a control, take off one or change (D80): one that does what an
        Operator cannot do himself. Today: the two that draw an access code on the display (the "hold" actions)."""
        spec = midi_mod.ACTIONS.get(name) if isinstance(name, str) else None
        return bool(spec) and spec[0] == "hold"

    def _owner_control(self, ctl):
        """A control of a standard layout that is the Owner's: what it does, or what it does in a layer."""
        does = [ctl.get("action")] + list((ctl.get("layers") or {}).values())
        return any(isinstance(a, dict) and self._owner_action(a.get("action")) for a in does)

    def _owner_numbers(self, current, source):
        """The (kind, number) pairs a mapping for `source` must stay off for anyone but the Owner: where one of his
        mappings sits (for any controller, on any channel) and where a standard layout has a control that shows an
        access code (of that controller, or of every controller that is known for a mapping for any). A mapping for
        one controller or one channel is matched before a general one, so a mapping there would switch his off
        without touching it (the re-check of #120)."""
        taken = {(e.get("kind"), e.get("number")) for e in current if self._owner_action(e.get("action"))}
        for name in (sorted(self.midi.known_sources()) if source == "*" else [source]):
            profile = self.midi.profile_of(name) if isinstance(name, str) else None
            for ctl in (profile or {}).get("controls", []):
                if self._owner_control(ctl):
                    taken.add((ctl["send"]["type"], ctl["send"]["number"]))
        return taken

    OWNER_MAPPING = "a control that shows an access code is the owner's to set, change or remove (owner access needed)"
    REMOTE_MAPPING = "a control that shows an access code is never set or changed through remote support; ask someone at the studio"

    def set_midi(self, body, device, client):
        self._need_control("control-midi", self.midi)
        if (not Auth.allows(device, "full") or device.get("remote") or self.support.is_remote(client)) and ("standard" in body or ("controller" in body and "lights" not in body and "brightness" not in body)):
            # an Operator edits the layout (D80), never a control that shows an access code: switching the standard
            # layout of a controller on or off would add or remove such a control if its layout has one
            profile = self.midi.profile_of(body.get("controller")) if isinstance(body.get("controller"), str) else None
            if profile is None or any(self._owner_control(c) for c in profile["controls"]):
                if device.get("remote"):
                    self.support.refused(device, "switching a standard MIDI layout that has a control that shows an access code")
                raise ApiError(403, "the standard layout of this controller has a control that shows an access code, "
                                    "or the controller is not plugged in: switching it is the owner's (owner access needed)")
        known = self.midi.known_sources()

        def check(new, current):
            return midi_mod.validate(new, current, known)
        return self._set_control("midi", "control-midi", self.midi, check, midi_mod.MidiError, body)

    def midi_learn(self, body, device, client):
        """Start (or cancel) waiting for the next control the owner moves or presses on any controller."""
        self._need_control("control-midi", self.midi)
        if not self.settings.data["control"]["midi"]["enabled"]:
            raise ApiError(409, "turn MIDI on first")
        start = body.get("start")
        if not isinstance(start, bool):
            raise bad("start must be true or false")
        (self.midi.start_learn if start else self.midi.cancel_learn)()
        return self.midi.status()

    def midi_lights(self, body, device, client):
        """{"controller": name, "test": true}: run the short sweep over that controller's lights. The request names a
        controller and nothing else; what is written comes from its profile file."""
        self._need_control("control-midi", self.midi)
        name = body.get("controller")
        if not isinstance(name, str) or not midi_mod.SOURCE.fullmatch(name):
            raise bad("name the controller")
        if body.get("test") is not True or set(body) != {"controller", "test"}:
            raise bad("send controller and test: true")
        try:
            self.midi.test_lights(name)
        except midi_mod.MidiError as e:
            raise ApiError(409, str(e))
        return self.midi.status()

    def midi_map(self, body, device, client):
        """See _midi_map. What a support session is refused here is a line in its log (D84), written after the
        settings lock is let go."""
        try:
            return self._midi_map(body, device, client)
        except ApiError as e:
            if e.message == self.REMOTE_MAPPING:
                self.support.refused(device, "setting a MIDI control that shows an access code")
            raise

    def _midi_map(self, body, device, client):
        """Add, remove or clear mappings. {"add": {kind, number, channel, source, action, ...}}, {"remove": id}, {"clear": true}.
        For a recognised controller: {"set": {"controller", "control", "action": {...}}} makes one control of its
        drawn layout do something else, and {"reset": {"controller", "control"?}} goes back to the standard for one
        control or for the whole controller. Both only add or remove the person's own mappings."""
        self._need_control("control-midi", self.midi)
        # D84: a support session, whatever its role, is held to the Operator's rule for a control that shows an access
        # code (never set, never changed), with one difference: it may take such a mapping away.
        remote = bool(device.get("remote")) or self.support.is_remote(client)
        owner = Auth.allows(device, "full") and not remote

        def owners(entries):            # the mappings an Operator leaves exactly as they are
            return [e for e in entries if self._owner_action(e.get("action"))]
        with self.settings.lock:
            current = list(self.settings.data["control"]["midi"]["map"])
            try:
                if "set" in body or "reset" in body:
                    ask = body.get("set", body.get("reset"))
                    name = ask.get("controller") if isinstance(ask, dict) else None
                    if not isinstance(name, str) or not midi_mod.SOURCE.fullmatch(name):
                        raise bad("name the controller")
                    profile = self.midi.profile_of(name)        # the layout the hub matched for the connected controller
                    if profile is None:
                        raise ApiError(404, "that controller is not plugged in, or has no built-in layout")
                    if "set" in body and not owner and any(c["id"] == ask.get("control") and self._owner_control(c) for c in profile["controls"]):
                        raise ApiError(403, self.REMOTE_MAPPING if remote else self.OWNER_MAPPING)
                    if "reset" in body and remote and any(self._owner_control(c) for c in profile["controls"] if ask.get("control") in (None, c["id"])):
                        raise ApiError(403, self.REMOTE_MAPPING)          # back to the standard would put a code control back
                    if "set" in body:
                        changed = midi_mod.set_override(current, profile, name, ask.get("control"), ask.get("action"))
                    else:
                        changed = midi_mod.reset_entries(current, profile, name, ask.get("control"))
                elif "add" in body:
                    changed = midi_mod.add_entry(current, body["add"])
                elif "remove" in body:
                    if not any(e["id"] == body["remove"] for e in current):
                        raise ApiError(404, "no such mapping")
                    changed = [e for e in current if e["id"] != body["remove"]]
                elif body.get("clear") is True:
                    changed = [] if owner or remote else owners(current)       # an Operator's "clear" leaves the owner's
                else:
                    raise bad("send add, remove or clear")
            except midi_mod.MidiError as e:
                raise bad(str(e))
            if remote and any(e not in current for e in owners(changed)):
                raise ApiError(403, self.REMOTE_MAPPING)          # none added, none changed; taking one away is allowed
            if not owner and not remote and owners(changed) != owners(current):
                raise ApiError(403, self.OWNER_MAPPING)
            if not owner:                   # nor a mapping of his own in front of one of the Owner's
                for e in changed:
                    if e not in current and (e.get("kind"), e.get("number")) in self._owner_numbers(current, e.get("source")):
                        raise ApiError(403, self.REMOTE_MAPPING if remote else self.OWNER_MAPPING)
            self.settings.data["control"]["midi"]["map"] = changed
            try:
                self.settings.save()
            except Exception:
                self.settings.data["control"]["midi"]["map"] = current    # memory and disk must not disagree
                raise
        self.midi.cancel_learn()
        return self.midi.status()

    # --- schedule ------------------------------------------------------
    def _need_scheduler(self):
        if self.scheduler is None or not self.registry.enabled("scheduler"):
            raise ApiError(409, "turn on the Scheduler module in System first")

    def get_schedule(self, body, device, client):
        self._need_scheduler()
        return self.scheduler.status()

    def set_schedule(self, body, device, client):
        from . import scheduler as scheduler_mod
        self._need_scheduler()
        try:
            clean = scheduler_mod.validate(body)
        except scheduler_mod.ScheduleError as e:
            raise bad(str(e))
        if self.through_support(device, client):
            # D99: a helper may remove or keep an entry that switches projectors off, but not add or change one.
            # What the owner planned keeps running at its time.
            scenes = {s["id"]: s for s in ((self.settings.data.get("room") or {}).get("scenes") or []) if isinstance(s, dict)}

            def off(e):
                if e.get("action") == "projector_off":
                    return True
                s = scenes.get(e.get("scene")) if e.get("action") == "scene" else None
                return bool(s) and any(isinstance(r, dict) and r.get("power") == "off" for r in s.get("groups") or [])
            had = {json.dumps(e, sort_keys=True) for e in (self.settings.data.get("schedule") or {}).get("entries") or []}
            if any(off(e) and json.dumps(e, sort_keys=True) not in had for e in clean.get("entries") or []):
                self.refuse_remote_off(device, client, "a schedule entry that switches projectors off")
        with self.settings.lock:
            self.settings.data["schedule"] = clean
            self.settings.save()
        return self.scheduler.status()

    # --- network (wired and Wi-Fi) -------------------------------------
    @staticmethod
    def _run_ip():
        try:
            r = subprocess.run(["ip", "-j", "-4", "addr", "show"], capture_output=True, text=True, timeout=5)
            return json.loads(r.stdout) if r.returncode == 0 else []
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return []

    def _need_network_module(self):
        if not self.registry.enabled("network"):
            raise ApiError(409, "turn on the Network module in System first")

    def _netd(self, message):
        if self.net is None:
            raise ApiError(503, "network settings are not available on this system")
        try:
            reply = self.net.request(message)
        except netcfg.NetError as e:
            raise ApiError(503, str(e))
        if not reply.get("ok"):
            raise ApiError(409, reply.get("error", "the network helper refused"))
        return reply

    def _local_status(self):
        addrs = {}
        for entry in self._ip_json():
            addrs[entry.get("ifname")] = ["%s/%s" % (a.get("local"), a.get("prefixlen")) for a in entry.get("addr_info", [])
                                          if a.get("family") == "inet"]
        interfaces = netcfg.list_interfaces(self._sysfs)
        for i in interfaces:
            i["addresses"] = addrs.get(i["name"], [])
        return interfaces

    def get_network(self, body, device, client):
        self._need_network_module()
        out = {"interfaces": self._local_status(), "pending": None, "helper": False, "modes": list(netcfg.MODES),
               "wifi_modes": list(netcfg.WIFI_MODES), "wifi": None}
        if self.net is not None:
            try:
                reply = self.net.request({"cmd": "status", "wifi": True})
                if reply.get("ok"):
                    out["pending"], out["helper"] = reply.get("pending"), True
                    out["reverting"] = bool(reply.get("reverting"))
                    out["wifi"] = reply.get("wifi")
            except netcfg.NetError:
                pass
        return out

    def _networks_in_use(self):
        import ipaddress
        out = []
        for entry in self._ip_json():
            if entry.get("ifname") == "lo":
                continue
            for a in entry.get("addr_info", []):
                try:
                    out.append((entry.get("ifname"), ipaddress.ip_network("%s/%s" % (a["local"], a["prefixlen"]), strict=False)))
                except (KeyError, ValueError):
                    pass
        return out

    def _checked_config(self, body):
        try:
            return netcfg.validate(body, netcfg.list_interfaces(self._sysfs), self._networks_in_use())
        except netcfg.NetError as e:
            raise bad(str(e))

    def plan_network(self, body, device, client):
        self._need_network_module()
        cfg = self._checked_config(body)
        if self.net is not None:
            try:
                reply = self.net.request({"cmd": "plan", "config": cfg})
                if reply.get("ok"):
                    return {"config": netcfg.public(reply["config"]), "commands": reply["commands"]}
            except netcfg.NetError:
                pass
        return {"config": netcfg.public(cfg), "commands": netcfg.preview(netcfg.plan(cfg))}

    def apply_network(self, body, device, client):
        self._need_network_module()
        cfg = self._checked_config(body)  # the helper validates again; refusing early gives a clear 400
        reply = self._netd({"cmd": "apply", "config": cfg})
        self.event("network", "The network settings were changed.", who=(device or {}).get("name"))
        return {"pending": reply.get("pending"), "config": netcfg.public(cfg)}  # never the Wi-Fi password

    def scan_wifi(self, body, device, client):
        self._need_network_module()
        iface = body.get("iface") if isinstance(body, dict) else None
        if not isinstance(iface, str) or not netcfg.IFACE.fullmatch(iface):
            raise bad("iface must be a Wi-Fi port name")
        return {"networks": self._netd({"cmd": "scan", "iface": iface}).get("networks", [])}

    def confirm_network(self, body, device, client):
        # not gated on the module: a pending change must always be confirmable or revertable
        return {"pending": self._netd({"cmd": "confirm"}).get("pending")}

    def revert_network(self, body, device, client):
        return {"pending": self._netd({"cmd": "revert"}).get("pending")}

    # --- routing -------------------------------------------------------
    def routes(self):
        out = self._routes()
        out.update(self.boxcare.routes())      # /api/system/settings/*, /api/system/diagnostics, /api/system/factory-reset
        return out

    def _routes(self):
        # (method, path) -> (minimum role or None, handler). view: Guest, live: Operator, full: Owner (D80). The role
        # is not the whole rule: Api.gate also holds controllers and support to policy.LEGACY_LIVE and lets a Guest
        # use the forms in policy.GUEST while guest controls are open. A new route needs a row in tests/test_roles.py.
        return {
            ("GET", "/api/hello"): (None, self.hello),
            ("POST", "/api/pair"): (None, self.pair),
            ("POST", "/api/session"): (None, self.session),
            ("GET", "/api/status"): ("view", self.status),
            ("GET", "/api/media"): ("view", self.media),
            ("GET", "/api/pads"): ("view", self.get_pads),
            ("GET", "/api/modules"): ("view", self.get_modules),
            ("GET", "/api/theme"): ("view", self.get_theme),
            ("GET", "/api/osc"): ("view", self.get_osc),
            ("POST", "/api/osc"): ("full", self.set_osc),
            ("GET", "/api/osc/messages"): ("full", self.osc_messages),
            ("POST", "/api/osc/key"): ("full", self.osc_key),
            ("POST", "/api/osc/feedback"): ("full", self.osc_feedback),
            ("POST", "/api/play"): ("live", self.play),
            ("GET", "/api/sources"): ("live", self.get_sources),          # sources 2 to N (D101): the Operator's, as play
            ("POST", "/api/sources"): ("live", self.set_sources),
            ("GET", "/api/render"): ("live", self.get_render),            # render nodes (D94): seen by the Operator,
            ("POST", "/api/render"): ("full", self.set_render),           # kept by the Owner,
            ("POST", "/api/render/cue"): ("live", self.render_cue),       # and cued by hand by the Operator
            ("GET", "/api/sound"): ("live", self.get_sound),              # sound reactivity (D96): seen by the Operator,
            ("GET", "/api/sound/levels"): ("live", self.sound_levels),    # the meter alone,
            ("POST", "/api/sound"): ("full", self.set_sound),             # the device, on and off and sending: the Owner's,
            ("POST", "/api/sound/map"): ("live", self.set_sound_map),
            ("GET", "/api/tempo"): ("live", self.get_tempo),               # the box clock (D116): seen by the Operator,
            ("POST", "/api/tempo"): ("live", self.set_tempo),             # its tempo and phase set by the Operator and the Owner,
            ("POST", "/api/tempo/tap"): ("live", self.clock_tap),         # and tapped, also from MIDI and OSC
            ("POST", "/api/tempo/link"): ("full", self.set_link),         # following an Ableton Link session: the Owner's (D117)
            ("POST", "/api/sound/source"): ("live", self.set_sound_source),  # between the allowed sources: the Owner's and an Operator's (D97)     # the shader input: the Operator's
            ("POST", "/api/control"): ("live", self.control),
            ("POST", "/api/blackout"): ("live", self.blackout),
            ("POST", "/api/fadeout"): ("live", self.fadeout),
            ("POST", "/api/fadein"): ("live", self.fadein),
            ("POST", "/api/fade"): ("live", self.fade),
            ("POST", "/api/testpattern"): ("live", self.test_pattern),
            ("GET", "/api/screen"): ("full", self.get_screen),          # the screen's mode (D90): the Owner's
            ("POST", "/api/screen"): ("full", self.set_screen),
            ("POST", "/api/screen/confirm"): ("full", self.confirm_screen),     # never through the support tunnel (D84)
            ("GET", "/api/output"): ("full", self.get_output),                  # which connector the picture goes to, and the AV output (D128)
            ("POST", "/api/output"): ("full", self.choose_output),
            ("POST", "/api/output/av"): ("full", self.choose_av),
            ("POST", "/api/screen/revert"): ("full", self.revert_screen),
            ("GET", "/api/renderer"): ("full", self.get_renderer),      # which program draws (D95): the Owner's
            ("POST", "/api/renderer"): ("full", self.set_renderer),     # never through the support tunnel (D84)
            ("GET", "/api/stats-overlay"): ("full", self.get_stats_overlay),    # the Owner's debugging overlay on the output (D133):
            ("POST", "/api/stats-overlay"): ("full", self.set_stats_overlay),   # not in policy.LEGACY_LIVE or GUEST, no OSC address
            ("POST", "/api/testtone"): ("live", self.test_tone),
            ("POST", "/api/media/info"): ("view", self.media_info),
            ("POST", "/api/media/import"): ("live", self.import_usb),
            ("GET", "/api/media/import"): ("view", self.import_status),
            ("POST", "/api/media/import/cancel"): ("live", self.import_cancel),
            ("GET", "/api/system"): ("view", self.system_info),
            ("POST", "/api/system/reboot"): ("full", self.reboot),
            ("POST", "/api/system/poweroff"): ("full", self.poweroff),
            ("POST", "/api/system/clock"): ("full", self.set_clock),
            ("GET", "/api/timezone"): ("full", self.get_timezone),         # J-129: the Owner's; never set through the support tunnel
            ("POST", "/api/timezone"): ("full", self.set_timezone),
            ("GET", "/api/heartbeat"): ("full", self.get_heartbeat),           # J-057: the Owner's; never set or tested through the support tunnel
            ("POST", "/api/heartbeat"): ("full", self.set_heartbeat),
            ("POST", "/api/heartbeat/test"): ("full", self.heartbeat_test),
            ("GET", "/api/system/update"): ("full", self.update_status),
            ("POST", "/api/system/update"): ("full", self.start_update),
            ("POST", "/api/system/update/rollback"): ("full", self.start_rollback),      # J-057, D150: the Owner's, at the studio (support.REMOTE_DENY)
            ("POST", "/api/mix"): ("live", self.set_mix),
            # live, not full: a presenter may handle the GUEST code. Each handler checks the role again per action.
            ("GET", "/api/access"): ("live", self.get_access),
            ("POST", "/api/access/code"): ("live", self.make_join_code),
            ("POST", "/api/access/cancel"): ("live", self.cancel_join_code),
            ("POST", "/api/access/screen"): ("live", self.show_access),
            ("POST", "/api/access/controller"): ("full", self.set_controller_code),      # the switches and Cancel only (D61)
            # Ask to join (D176): the asker has no login and holds its request by the secret alone; only an Owner answers
            ("POST", "/api/access/ask"): (None, self.ask_join),
            ("POST", "/api/access/ask/wait"): (None, self.ask_wait),
            ("POST", "/api/access/ask/cancel"): (None, self.ask_cancel),
            ("POST", "/api/access/asks/answer"): ("full", self.ask_answer),
            ("POST", "/api/access/asks/switch"): ("full", self.ask_switch),
            ("POST", "/api/access/asks/pause"): ("full", self.ask_pause),
            ("GET", "/api/inputs"): ("view", self.get_inputs),
            ("GET", "/api/overlay"): ("view", self.get_overlay),
            ("POST", "/api/overlay"): ("live", self.set_overlay),
            ("GET", "/api/health"): ("view", self.get_health),
            ("GET", "/api/nodes"): ("live", self.get_nodes),                       # D127: Operator and Owner; not a controller or a support login
            ("POST", "/api/nodes/discovery"): ("full", self.set_nodes_discovery),
            ("GET", "/api/fleet"): ("full", self.get_fleet),                        # D132: the Owner's, over https; the card is the server's (policy.NO_GATE)
            ("POST", "/api/fleet/accept"): ("full", self.set_fleet_accept),
            ("POST", "/api/fleet/list"): ("full", self.post_fleet_list),
            ("POST", "/api/fleet/accepted"): ("full", self.post_fleet_accepted),
            ("POST", "/api/fleet/accepted/remove"): ("full", self.post_fleet_accepted_remove),
            ("POST", "/api/fleet/accepted/look"): ("full", self.post_fleet_accepted_look),
            ("POST", "/api/fleet/sync"): ("full", self.post_fleet_sync),
            ("POST", "/api/fleet/remove"): ("full", self.post_fleet_remove),            # D132 4d: remove a node from this cluster; the Owner's, by name (tests/test_carried_roles.py)
            ("POST", "/api/fleet/allow"): ("full", self.post_fleet_allow),
            ("POST", "/api/fleet/allow/by"): ("full", self.post_fleet_allow_by),
            ("POST", "/api/handover/ticket"): ("live", self.post_handover_ticket),     # D132 4a: Operator and Owner, over https, never a controller or a support login
            ("GET", "/api/support"): ("view", self.get_support),
            ("POST", "/api/support/config"): ("full", self.set_support),
            ("POST", "/api/support/start"): ("full", self.start_support),
            ("POST", "/api/support/extend"): ("full", self.extend_support),
            ("POST", "/api/support/stop"): ("live", self.stop_support),
            ("POST", "/api/support/login"): (None, self.support_login),
            ("GET", "/api/sync"): ("view", self.get_sync),
            ("POST", "/api/sync"): ("full", self.set_sync),
            ("GET", "/api/mapper"): ("view", self.get_mapper),
            ("POST", "/api/mapper"): ("live", self.set_mapper),
            ("POST", "/api/mapper/remote"): ("full", self.mapper_controllers),
            ("POST", "/api/mapper/nudge"): ("live", self.mapper_nudge),
            ("GET", "/api/shaders"): ("view", self.shaders.api_get),
            ("POST", "/api/shaders"): ("live", self.shaders.api_set),
            ("POST", "/api/shaders/play"): ("live", self.shader_play),
            ("POST", "/api/shaders/values"): ("live", self.shaders.api_values),
            ("POST", "/api/shaders/step"): ("live", self.shaders.api_step),
            ("POST", "/api/shaders/preset"): ("live", self.shaders.api_preset),
            ("POST", "/api/shaders/presets"): ("live", self.shaders.api_presets),
            ("POST", "/api/vibes"): ("live", self.vibes.api_vibes),
            ("GET", "/api/effects"): ("view", self.effects.api_get),
            ("POST", "/api/effects"): ("live", self.effects.api_put),
            ("POST", "/api/effects/values"): ("live", self.effects.api_values),
            ("POST", "/api/effects/step"): ("live", self.effects.api_step),
            ("POST", "/api/effects/preset"): ("live", self.effects.api_preset),
            ("POST", "/api/effects/presets"): ("live", self.effects.api_presets),
            ("POST", "/api/effects/library"): ("live", self.effects.api_library),
            ("POST", "/api/effects/config"): ("live", self.effects.api_config),
            # chains of effects on any source (D106 step b): the Owner's and an Operator's, as the sources are (D101)
            ("GET", "/api/effects/chain"): ("live", self.chains.api_get),
            ("POST", "/api/effects/chain"): ("live", self.chains.api_post),
            # the Strobe (strobe.py): a flash held down that stops when let go. Not a Guest's, ever; the hold routes are also a
            # controller's (MIDI, OSC), on purpose, and are refused to remote support (a helper cannot see the room).
            ("GET", "/api/strobe"): ("live", self.strobe.api_get),
            ("POST", "/api/strobe"): ("live", self.strobe.api_set),
            ("POST", "/api/strobe/hold"): ("live", self.strobe.api_hold),
            ("POST", "/api/strobe/renew"): ("live", self.strobe.api_renew),
            ("POST", "/api/strobe/release"): ("live", self.strobe.api_release),
            ("GET", "/api/projectors"): ("view", self.get_projectors),
            ("POST", "/api/projectors"): ("full", self.set_projectors),
            ("POST", "/api/projector"): ("live", self.projector_action),
            ("GET", "/api/room"): ("view", self.room.api_get),
            ("POST", "/api/feedback"): ("view", self.feedback_send),    # D147: any paired device, a Guest too, locked or not; never through support, never from a controller
            ("POST", "/api/feedback/visitor"): (None, self.feedback_visitor),   # D147 addendum: no login; the Owner's switch, the same-origin header, a JSON body of 4 KB at most, a limit for each address (server.py)
            ("POST", "/api/feedback/open"): ("full", self.feedback_open),      # D147 addendum: the Owner's switch for it; never through support
            ("GET", "/api/feedback/sticker"): ("full", self.feedback_sticker),
            ("POST", "/api/room"): ("live", self.room.api_set),
            ("POST", "/api/room/scene"): ("live", self.room.api_scene),
            ("POST", "/api/room/group"): ("live", self.room.api_group),
            ("GET", "/api/audio"): ("view", self.get_audio),
            ("POST", "/api/audio"): ("live", self.set_audio),
            ("GET", "/api/autostart"): ("view", self.get_autostart),
            ("POST", "/api/autostart"): ("live", self.set_autostart),
            ("POST", "/api/autostart/test"): ("live", self.test_autostart),
            ("GET", "/api/dmx"): ("full", self.get_dmx),
            ("POST", "/api/dmx"): ("full", self.set_dmx),
            ("GET", "/api/midi"): ("live", self.get_midi),          # a presenter may look at the layout; changing it is full
            ("POST", "/api/midi"): ("live", self.set_midi),               # the Operator's since D80 (the owner, 2026-10-10); a control
            ("POST", "/api/midi/learn"): ("live", self.midi_learn),       # that shows an access code stays the Owner's, checked in
            ("POST", "/api/midi/map"): ("live", self.midi_map),           # the handlers; the module's switch is the Owner's
            ("POST", "/api/midi/lights"): ("live", self.midi_lights),
            # NDI (D62, under D80): choosing a source the owner has allowed is running the room, the Operator's, through
            # /api/play; the list is his too (a Guest has no page for it). Adding addresses the box asks on the
            # network and the sound switch are system matters, the Owner's (and a support session's, as Streams: D63).
            ("GET", "/api/ndi"): ("live", self.get_ndi),
            ("POST", "/api/ndi"): ("full", self.set_ndi),
            ("GET", "/api/ndi/discovery"): ("full", self.get_ndisc),       # the discovery server on this box (D85): the Owner's
            ("POST", "/api/ndi/discovery"): ("full", self.set_ndisc),
            ("GET", "/api/streams"): ("view", self.get_streams),
            ("POST", "/api/streams"): ("full", self.set_streams),
            ("GET", "/api/schedule"): ("view", self.get_schedule),
            ("POST", "/api/schedule"): ("live", self.set_schedule),
            ("GET", "/api/network"): ("full", self.get_network),
            ("POST", "/api/network/plan"): ("full", self.plan_network),
            ("POST", "/api/network/apply"): ("full", self.apply_network),
            ("POST", "/api/network/confirm"): ("full", self.confirm_network),
            ("POST", "/api/network/revert"): ("full", self.revert_network),
            ("POST", "/api/network/scan"): ("full", self.scan_wifi),
            ("GET", "/api/graphics"): ("live", self.get_graphics),
            ("POST", "/api/graphics"): ("live", self.set_graphics),
            ("POST", "/api/graphics/remote"): ("full", self.graphics_controllers),
            ("GET", "/api/graphics/fonts"): ("live", self.graphics_fonts),
            ("GET", "/api/graphics/file"): ("live", self.graphics_files),
            ("POST", "/api/graphics/file"): ("live", self.graphics_file_change),
            ("POST", "/api/media/delete"): ("live", self.delete_media),
            ("POST", "/api/media/rename"): ("live", self.rename_media),
            ("POST", "/api/pads"): ("live", self.set_pad),
            ("POST", "/api/theme"): ("live", self.set_theme),
            ("POST", "/api/theme/add"): ("full", self.add_theme),
            ("POST", "/api/theme/remove"): ("full", self.remove_theme),
            ("POST", "/api/theme/export"): ("live", self.export_theme),
            ("GET", "/api/devices"): ("live", self.devices),
            ("POST", "/api/devices/invite"): ("live", self.invite),
            ("POST", "/api/devices/revoke"): ("live", self.revoke),
            ("POST", "/api/pin/rotate"): ("full", self.rotate_pin),
            ("POST", "/api/pin/unlock"): ("full", self.unlock_pairing),
            ("POST", "/api/pin/show"): ("full", self.show_pin),           # the owner PIN, to the owner only (D77)
            ("GET", "/api/recovery"): ("full", self.get_recovery),        # recovery codes and the stick (D81)
            ("POST", "/api/recovery/codes"): ("full", self.make_recovery),
            ("POST", "/api/recovery/cancel"): ("full", self.cancel_recovery),
            ("POST", "/api/recovery/usb"): ("full", self.set_recovery_usb),
            ("POST", "/api/logout"): (None, self.logout),                 # any role; None: a dead token is logged out already
            ("POST", "/api/player/restart"): ("live", self.stop_player),
            ("POST", "/api/guests"): ("live", self.set_guests),            # the lock on guest controls (D80)
        }

    @staticmethod
    def require(device, role):
        if device is None:
            raise ApiError(401, "pair this device first")
        if not Auth.allows(device, role):
            raise ApiError(403, "this device may not do that (%s access needed)" % role)

    MODULE_ROUTE = "/api/modules/*"          # how POST /api/modules/<id> is named in the policy lists

    def gate(self, method, path, body, device, client, need=False, after=None):
        """The one check every request passes (D80), also the paths the server answers outside the route table
        (policy.OUTSIDE). Raises ApiError; returns the body the handler gets. In order: the support tunnel's rules;
        the box's own callers and a support session below full stay inside policy.LEGACY_LIVE; the route's minimum
        role; and for a Guest above his role, the guest controls (the lock, the forms, the limits, the confirm)."""
        from . import support as support_mod
        key = (method, path)
        if need is False:
            need = policy.OUTSIDE[key]
        try:                      # requests through the support tunnel: only support's login, never some things
            self.support.guard(method, path, device, client)
        except support_mod.SupportApiError as e:
            # D84, the security review: what a session was refused is in its log. Only for what no session may do
            # (REMOTE_DENY and the prefixes), asked through the tunnel; the route is named, never what was sent.
            if self.support.is_remote(client) and (key in support_mod.REMOTE_DENY or path.startswith(support_mod.REMOTE_DENY_PREFIX)):
                self.support.refused(device, "%s %s" % (method, path))
            raise ApiError(e.status, e.message)
        if need is None:
            return body
        if device is None:
            raise ApiError(401, "pair this device first")
        if method == "POST" and re.match(r"^/api/modules/([^/]+)$", path):
            key = (method, self.MODULE_ROUTE)
        if policy.held_to_legacy(device) and key not in policy.LEGACY_LIVE:
            raise ApiError(403, "this cannot be done from a controller or a support session of this kind")
        if Auth.allows(device, need):
            return body
        if policy.is_guest(device) and need == "live" and key in policy.GUEST:
            try:
                body, finish = self.guests.admit(method, path, body, device, client)
                if after is None:                   # nobody will say how it went (no path outside the route table is a guest's)
                    finish(False)
                    raise ApiError(403, "a guest may not do that (operator access needed)")
                after.append(finish)
                return body
            except policy.Refused as e:
                err = ApiError(e.status, e.message, e.retry_after)
                err.extra = e.extra
                raise err
        raise ApiError(403, "this device may not do that (%s access needed)" % policy.NAMES[need].lower())

    def set_guests(self, body, device, client):
        """{"locked": true | false}: an Operator or an Owner locks or opens guest controls for the whole box. Kept in
        the settings; a guest's next request sees it."""
        self._remote_owner(device, client, "the lock on guest controls")      # D84: as the other opened handlers ask
        locked = body.get("locked")
        if not isinstance(locked, bool) or len(body) != 1:
            raise bad("send locked: true or false")
        try:
            out = self.guests.set_locked(locked)
        except OSError as e:
            raise ApiError(500, "could not save: %s" % (e.strerror or e))
        self.log("nxlx-web: guest controls %s by device %s (%s, from %s)"
                 % ("locked" if locked else "opened", device.get("id"), device.get("role"), client))
        self.support.note(device, "locked guest controls" if locked else "opened guest controls")
        return {"guest_controls": out}

    def handle(self, method, path, body, device, client):
        self.presence.seen(device)               # a request from this device: connected now (D126)
        try:
            m = re.match(r"^/api/modules/([^/]+)$", path)
            if m and method == "POST":
                need, handler = "full", lambda b, d, c: self.set_module(m.group(1), b, d, c)
            else:
                route = self.routes().get((method, path))
                if route is None:
                    known = any(p == path for (_, p) in self.routes()) or bool(m)
                    raise ApiError(405 if known else 404, "method not allowed" if known else "not found")
                need, handler = route
            after = []                # for a guest's action: what to do once it is known whether it happened (policy.admit)
            body = self.gate(method, path, body if isinstance(body, dict) else {}, device, client, need, after)
            done = False
            try:
                out = handler(body, device, client)
                done = True
            finally:
                for finish in after:
                    finish(done)
            self.support.used(device, method, path)      # D84: what a support login changed is in its session's log
            if self._still_paired(device):               # not one that this very request removed (a revoke, a reset)
                self.presence.changed(device, method, path, body)  # D126: which control area it changed, for "changed by ... 12 s ago"
            return 200, out
        except ApiError as e:
            payload = dict(getattr(e, "extra", None) or {}, error=e.message)
            if e.retry_after:
                payload["retry_after"] = e.retry_after
            return e.status, payload
