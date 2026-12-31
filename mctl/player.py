# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""nxlx-player core: one mpv process controlled over its JSON IPC socket.

This replaces omxplayer plus D-Bus. A single long-lived mpv is started idle and
clips are switched with `loadfile`, so changing clips does not tear down the
window (no black gap like the old stopall plus new process).
"""

import functools
import json
import math
import os
import signal
import socket
import stat
import subprocess
import sys
import threading
import time

from . import locks, looplist, paths

VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".wmv")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".gif")
AUDIO_EXTENSIONS = (".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".opus")
ENDINGS = ("loop", "stop", "next", "hold")      # what happens when a clip (or the list) ends


class PlayerError(Exception):
    pass


def runtime_dir():
    """The folder this process writes into (mctl/paths.py): created if missing, refused if it is not private."""
    try:
        return paths.own_dir()
    except paths.UnsafeDirectory as e:
        raise PlayerError(str(e))


CONCAT_HEAD = b"ffconcat"
ID3_HOPS = 8                    # tags read past before the file is left alone


def names_other_files(path):
    """Whether the file at `path` is an ffconcat list under any name. mpv judges a file by its content, and FFmpeg's
    concat demuxer opens the files a list names by itself, past access-references=no: a text file called x.mp4 could
    play another file of its folder (D118, measurements/2026-10-31-loop-concat). FFmpeg looks at the very first bytes
    and, as for any file, past an ID3 tag. A byte order mark or white space before the word is not detected
    (seen on the node, FFmpeg 7.1.5), so neither is looked for here. Only a regular file is opened: a live input's pipe
    would never answer."""
    try:
        if not stat.S_ISREG(os.stat(path).st_mode):
            return False
        with open(path, "rb") as f:
            at = 0
            for _ in range(ID3_HOPS):
                f.seek(at)
                head = f.read(10)
                if head.startswith(CONCAT_HEAD):
                    return True
                if head[:3] != b"ID3" or len(head) < 10 or any(b & 0x80 for b in head[6:]):
                    return False
                at += 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) + (10 if head[5] & 0x10 else 0)
    except (OSError, TypeError, ValueError):
        pass
    return False


def expand_media(paths, extensions=VIDEO_EXTENSIONS + IMAGE_EXTENSIONS):
    """Expand directories into sorted media files; keep URLs and files as given. Every local file of every way of
    playing passes here (source 1, a crossfade, sources 2 to N, a list of clips), and an ffconcat list in disguise
    ends here: it is not a playable file (names_other_files). The lists the box writes itself never come this way."""
    out = []
    for p in paths:
        if "://" in p:
            out.append(p)
        elif os.path.isdir(p):
            for name in sorted(os.listdir(p)):
                if name.lower().endswith(extensions) and not name.startswith(".") and not names_other_files(os.path.join(p, name)):
                    out.append(os.path.join(p, name))
        elif not names_other_files(p):
            out.append(p)
    return out


def open_socket_when_ready(path, mode=0o660, timeout=15.0, poll=0.05):
    """Wait for a unix socket to appear at `path` and give it `mode`. True if it did. The caller must have
    removed any old socket first, or a stale file would be mistaken for the new one."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if stat.S_ISSOCK(os.stat(path).st_mode):
                os.chmod(path, mode)
                return True
        except FileNotFoundError:
            pass
        except OSError:
            return False
        time.sleep(poll)
    return False


def detach_socket_opener(path, mode=0o660):
    """Start open_socket_when_ready in a fully detached grandchild, so the caller can exec mpv without leaving
    a zombie: the first child exits at once and is reaped here, and init adopts the grandchild."""
    pid = os.fork()
    if pid == 0:
        try:
            if os.fork() == 0:
                os.setsid()
                os._exit(0 if open_socket_when_ready(path, mode) else 1)
        finally:
            os._exit(0)
    os.waitpid(pid, 0)


# A player that this process has just started is deaf for a while: mpv answers nothing while it makes its window and
# its GPU output. Measured on CI's runners (Mesa's software GPU under xvfb, 2026-10-08, pull request #96; the runs
# are in the journal): at the first start of a player on a fresh machine, the first answer came 0.2 to 5.0 seconds
# after the request (19 machines: 6 of them over 2 seconds, the longest 5.04), with the player's threads asleep and
# the machine idle; every later start answered within half a second and every other request within a second. The
# deaf moment can also begin after the first answer (seen once, 2026-10-05: the first question answered, the next
# request lost, a test failed). So for START_GRACE seconds after a start a request waits up to START_WAIT for its
# answer. Only then: at any other time a player that says nothing for `timeout` is a fault, and the caller hears of
# it as soon as before. Nothing here says what a real board needs; this was a software GPU.
START_WAIT = 10.0
START_GRACE = 15.0


class Ipc:
    def __init__(self, path, timeout=2.0):
        self.path = path
        self.timeout = timeout
        self.patient_until = 0.0    # time.monotonic() until which a request waits START_WAIT (Player._spawn sets it)
        self.translate = None       # looplist.Clips, where a loop list may play: what is above sees a plain clip
        self._id = 0

    def request(self, *command, wait=None):
        """One command and its answer, as everything above the player sees it. `wait`: seconds to wait for it instead of
        the usual timeout (a request the player itself answers only after a bounded wait of its own, such as mctl-render's
        build of a program)."""
        if self.translate is not None:
            return self.translate.request(self.direct, command, wait)
        return self.direct(*command, wait=wait)

    def hold(self):
        """A connection that stays open, for what mpv ties to the client that made it: an `osd-overlay` is removed by mpv the
        moment the connection that created it closes (found on a Pi 3 with classic mpv: every request here is its own connection,
        so the stats overlay was drawn and taken off again at once). mctl-render keeps its overlays itself and does not care."""
        return HeldIpc(self.path, self.timeout)

    def batch(self, commands, wait=None):
        """Several commands in one connection, one round trip: a list of (ok, data) in the same order, `ok` False with the
        player's words as `data` for a command it refused (a property that is not there while nothing plays). The stats
        overlay asks its dozen questions a second this way. Raises PlayerError only when the player cannot be reached at
        all or answers nothing in time; an answer that did not arrive in time for the rest is (False, "no reply")."""
        if not commands:
            return []
        ids = []
        lines = []
        for command in commands:
            self._id += 1
            ids.append(self._id)
            lines.append(json.dumps({"command": list(command), "request_id": self._id}).encode() + b"\n")
        wait = wait if wait is not None else (
            max(self.timeout, START_WAIT) if time.monotonic() < getattr(self, "patient_until", 0.0) else self.timeout)
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(wait)
        got = {}
        try:
            s.connect(self.path)
            s.sendall(b"".join(lines))
            buf = b""
            deadline = time.monotonic() + wait
            while len(got) < len(ids) and time.monotonic() < deadline:
                try:
                    chunk = s.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(msg, dict) and msg.get("request_id") in ids:
                        ok = msg.get("error") == "success"
                        got[msg["request_id"]] = (ok, msg.get("data") if ok else msg.get("error"))
        except (ConnectionRefusedError, FileNotFoundError):
            raise PlayerError("player is not running")       # these words are Player.NOT_RUNNING
        except OSError as e:
            raise PlayerError("ipc error: %s" % e)
        finally:
            s.close()
        if not got:
            raise PlayerError("no reply from mpv")
        return [got.get(i, (False, "no reply")) for i in ids]

    def direct(self, *command, wait=None):
        """One command and its answer, as the player says it."""
        self._id += 1
        rid = self._id
        payload = json.dumps({"command": list(command), "request_id": rid}).encode() + b"\n"
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        wait = wait if wait is not None else (
            max(self.timeout, START_WAIT) if time.monotonic() < getattr(self, "patient_until", 0.0) else self.timeout)
        s.settimeout(wait)
        try:
            s.connect(self.path)
            s.sendall(payload)
            buf = b""
            deadline = time.monotonic() + wait
            while time.monotonic() < deadline:
                try:
                    chunk = s.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if msg.get("request_id") == rid:
                        if msg.get("error") != "success":
                            raise PlayerError("mpv: %s" % msg.get("error"))
                        return msg.get("data")
            raise PlayerError("no reply from mpv")
        except (ConnectionRefusedError, FileNotFoundError):
            raise PlayerError("player is not running")       # these words are Player.NOT_RUNNING
        except OSError as e:
            raise PlayerError("ipc error: %s" % e)
        finally:
            s.close()


class HeldIpc:
    """One mpv socket connection kept open: `request` is `Ipc.direct` on it. Closing it (`close`) ends everything mpv ties to
    this client, an osd-overlay among it. Not for several threads at once (the stats overlay holds its own lock). A broken
    connection raises PlayerError and is closed; the caller makes a new one."""

    def __init__(self, path, timeout=2.0):
        self.timeout, self._id, self._buf, self.sock = timeout, 0, b"", None
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(timeout)
        try:
            s.connect(path)
        except (ConnectionRefusedError, FileNotFoundError):
            s.close()
            raise PlayerError("player is not running")
        except OSError as e:
            s.close()
            raise PlayerError("ipc error: %s" % e)
        self.sock = s

    def request(self, *command):
        if self.sock is None:
            raise PlayerError("ipc error: the connection is closed")
        self._id += 1
        rid = self._id
        try:
            self.sock.sendall(json.dumps({"command": list(command), "request_id": rid}).encode() + b"\n")
            deadline = time.monotonic() + self.timeout
            while time.monotonic() < deadline:
                while b"\n" in self._buf:
                    line, self._buf = self._buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(msg, dict) and msg.get("request_id") == rid:       # events and old answers are passed over
                        if msg.get("error") != "success":
                            raise PlayerError("mpv: %s" % msg.get("error"))
                        return msg.get("data")
                chunk = self.sock.recv(65536)
                if not chunk:
                    raise OSError("the player closed the connection")
                self._buf += chunk
            raise OSError("no reply from mpv")
        except PlayerError:
            raise
        except OSError as e:
            self.close()
            raise PlayerError("ipc error: %s" % e)

    def close(self):
        s, self.sock = self.sock, None
        if s is not None:
            try:
                s.close()
            except OSError:
                pass


class Player:
    # Defaults for a Player made without __init__ (some tests do); __init__ gives every player its own lock.
    _lock = locks.make("player", reentrant=True)
    _mapping_shaders, _mapping_mode, _source, _source_pid, _carrier, source_epoch = [], False, None, None, None, 0
    _effect, _effect_pid, effect_serial, effect_ended, effect_8bit, clears = None, None, 0, "", False, 0
    cleared_by, _seen_pid, _new_expected = "", None, False
    _pid_lock = locks.make("player.pid")
    lists = None                                           # looplist.Lists: looping clips may play through a generated list (D118)
    _pipe_gone = None                                      # the pipe that was on the screen when mpv became another process
    _pipe, _pipe_pid, _pipe_path = False, None, None      # a live input's pipe is what was loaded last, the mpv it was loaded into, and which pipe

    def __init__(self, mpv_bin="mpv", extra_args=None, rundir=None):
        self.mpv_bin = mpv_bin
        self.extra_args = list(extra_args or [])
        # rundir is the folder THIS process writes (in the panel: the panel's own folder, where it puts the files it
        # hands to the player). The socket and the preview picture are in the player's folder, which only the
        # player creates; with an explicit rundir, or on a desk, that is the same folder (mctl/paths.py).
        self.rundir = rundir or runtime_dir()
        peer = rundir or paths.player_dir()
        self.socket_path = os.path.join(peer, paths.PLAYER_SOCKET)
        self.preview_path = os.path.join(peer, paths.PREVIEW)
        self.pid_path = os.path.join(self.rundir, paths.PLAYER_PID)
        self.ipc = Ipc(self.socket_path)
        self._proc = None
        # The player's shader list has two layers: a shader source (a generator drawn in place of a clip, see
        # mctl/shaders.py) and the projection mapping. Both are kept here so neither wipes the other.
        self._lock = locks.make("player", reentrant=True)        # its place among the locks: mctl/locks.py
        self._mapping_shaders = []
        self._mapping_mode = False
        self._source = None         # the generator shader file, only while its carrier picture is playing
        self._source_pid = None     # the mpv it was given to; a restarted mpv has lost it
        self._carrier = None        # the blank picture the source is drawn over, while it plays
        self.source_epoch = 0       # goes up each time what is playing changes hands; a shader rotation checks it
        # A third layer between the two: an effect, a filter shader over whatever plays (mctl/effects.py), a shader
        # source included (D74: both hook the same stage, and the order of the list makes the effect filter what
        # the source drew). It stays on when what plays changes and comes off when the screen is cleared (Stop, a
        # source taken off) and with a restart.
        self._effect = None         # the filter shader file
        self._effect_pid = None     # the mpv it was given to
        self.effect_serial = 0      # goes up each time an effect goes on or comes off; the effect's worker checks it
        self.effect_ended = ""      # why the last one came off: "off", "cleared", "restart", "refused", "format"
        self.effect_8bit = False    # 8-bit GPU buffers while an effect is on (the effects engine says: see _apply_fbo)
        # Goes up each time the screen is cleared (Stop, a shader taken off) and when the panel ends the player: the
        # moments after which an effect that was asked for before must not arrive. A change of what plays does not
        # move it, since an effect stays through that (D74); `effect_serial` does not do for it, since it moves on a
        # clearing only when an effect was on.
        self.clears = 0
        self.cleared_by = ""        # what moved it last: "stop", "cleared" (a shader taken off), "restart"
        self._seen_pid = None       # the mpv last heard from: another one is a new player, with nothing on its screen
        self._new_expected = False  # the panel ended the player (quit): the next new one is that restart, already counted
        self._pid_lock = locks.make("player.pid")       # a leaf: the look at the pid and the count are one step
        # The New renderer's own programs (D106): what each of source 1's slots holds (path, the player's pid), and
        # what mctl-render said of each program file it was given.
        self._native_loaded = [None, None]
        self._native_verdicts = {}
        # The chains of effects (D106 step b): {(source, slot): (path, the player's pid)}, for source 1's slots 2 and 3
        # (slot 1 is the effects engine's own effect, above) and slots 1 to 3 of sources 2 to N.
        self._chain = {}

    # --- lifecycle -------------------------------------------------------
    def attach_lists(self, lists):
        """From now on a looping clip may play through a generated list (mctl/looplist.py), and this side reads it as the
        clip. The panel's own Player only: the one with the settings and the folder."""
        self.lists = lists
        self.ipc.translate = looplist.Clips(lists)

    def _list_for(self, files, ending):
        """The list to load for `files` with `ending`, or None for the plain load: one local video to loop on the New
        renderer, whose length is known already. Asks nothing that takes time. The gates after this are the list's own."""
        if self.lists is None or ending != "loop" or len(files) != 1 or not files[0].lower().endswith(VIDEO_EXTENSIONS):
            return None
        if not self.crossfades():
            return None
        return self.lists.for_clip(files[0], self._lists_playing)

    def _lists_playing(self):
        """The paths the layers play, as the player says them: what a prune must leave. Raises PlayerError."""
        rows = self.ipc.direct("get_property", "mctl-sources")
        return [r.get("path") for r in rows if isinstance(r, dict)]

    def _front_list(self):
        """The View of the list source 1 plays, or None."""
        if self.lists is None or not self.lists.any():
            return None
        try:
            return self.lists.view(self.ipc.direct("get_property", "path"))
        except PlayerError:
            return None                     # nothing loaded, or a player that does not answer: not a list either way

    def is_running(self):
        try:
            self._note_pid(self.ipc.request("get_property", "pid"))
            return True
        except PlayerError:
            return False

    def _note_pid(self, pid):
        """Another mpv than the one last heard from (it crashed and its service started a new one, or the panel
        ended it): its screen began empty, which is a clearing for whatever was asked for before (see `clears`).
        Every play and every status asks for the pid, so it is noticed by whoever comes first."""
        crashed = False
        with self._pid_lock:                # status polls come from several threads, unlocked: one restart is counted once
            if self._seen_pid is None or pid != self._seen_pid:
                if self._own_start:         # a player this side has just started: fresh, with nothing to widen (and
                    self._own_start = False     # maybe still making its window: not a moment to wait on six answers)
                else:
                    self._widen_due = True  # a player this Player has not spoken to yet: see _widen
            if self._seen_pid is not None and pid != self._seen_pid:
                if self._new_expected:
                    # The panel itself ended the old one (quit), which was counted then. A wish made since is for
                    # the new player: it is not dropped for a restart it came after. (If that new player crashes
                    # before anyone has heard of it, the one after it is taken for it: two restarts counted as
                    # one. Harmless: nobody could have made a wish for a player that was never heard from.)
                    self._new_expected = False
                else:
                    self.clears += 1
                    self.cleared_by = "restart"
                    crashed = True
            self._seen_pid = pid
        if crashed and self.on_restart:
            try:
                self.on_restart()           # the event log (D125): the player started again that nobody here asked to end
            except Exception:
                pass
        if self._widen_due and not self._pipe_loading:
            self._widen()
        return pid

    _widen_due, _pipe_loading, _own_start = False, False, False
    on_restart = None

    def _widen(self):
        """The narrowing for the NDI stream with sound (MKV_ONLY) is a property of the whole mpv, taken back from an
        in-memory list (_pipe_globals). A panel that restarted while such a source was on the screen has no list, and
        mpv would keep refusing every decoder but raw video ("Failed to initialize a decoder" for every clip) until
        the player restarted (the review of 2026-10-11, M1). So at this Player's first word with a player, and again
        whenever the player is another process, the defaults are sent for every MKV_ONLY key, whatever this side
        remembers; not in the middle of a pipe load, which narrows on purpose (the load's own words come last)."""
        try:
            for k in self.PIPE_WHOLE:       # and the sound's delay of that load, which is the whole mpv's too
                self.ipc.request("set_property", k, self.PIPE_DEFAULTS[k])
        except PlayerError:
            return                          # the player is not answering: tried again at the next word with it
        self._widen_due = False
        if getattr(self, "_pipe_globals", None):
            self._pipe_globals = [k for k in self._pipe_globals if k not in self.PIPE_WHOLE] or None

    def mpv_command(self, audio_device=None, windowed=False):
        args = [self.mpv_bin, "--idle=yes", "--input-ipc-server=" + self.socket_path,
                "--no-terminal", "--really-quiet", "--osd-level=0", "--no-osc",
                "--keep-open=no", "--force-window=yes",
                # A file is judged by its content, not its name: a hostile drive can hold an "mp4" that is really a
                # playlist or EDL naming other files or URLs, plus sidecar subtitle and audio files. Play media only.
                # (--load-unsafe-playlists=no alone did not stop a fake .mp4 that was really a playlist: tested on a Pi 4.
                # --access-references=no does: such a file is no longer followed to other files or URLs.)
                "--load-unsafe-playlists=no", "--access-references=no", "--sub-auto=no", "--audio-file-auto=no", "--ytdl=no",
                "--load-scripts=no", "--load-auto-profiles=no",
                # --load-scripts=no does not stop mpv's built-in stats script (its own option does): it would cost a Lua VM
                # on every node and leave a key binding that draws mpv's own stats over the show. The panel's own stats
                # overlay (mctl/statsoverlay.py) draws with osd-overlay instead.
                "--load-stats-overlay=no"]
        if not windowed:
            args.append("--fullscreen")
        if audio_device:
            args.append("--audio-device=" + audio_device)
        args += self.extra_args
        return args

    def serve(self, audio_device=None, windowed=False, watch_screen=None, watch_off=None):
        """Run mpv in the foreground, replacing this process. For systemd: it
        supervises mpv and restarts it, and the socket is the control channel.
        `watch_screen(log, classic=...)` starts the watch for a screen that comes late, which ends this process
        (latescreen.for_service, given by `nxlx-player serve` only). Without it nothing is ever watched; `watch_off` is
        then the reason (latescreen.why_no_watch), logged once where the watch would have started."""
        if os.path.exists(self.socket_path):
            os.unlink(self.socket_path)
        args = self.mpv_command(audio_device, windowed)
        # The screen's mode (D90): one --drm-mode from the screen's own list, chosen here before this process becomes
        # mpv, with what was chosen and why written for the panel. Nothing where mpv does not draw through DRM.
        from . import hardware, latescreen, screenmode
        log = lambda line: print(line, file=sys.stderr, flush=True)
        if not watch_screen and watch_off:
            watch_screen = functools.partial(latescreen.say_off, watch_off)
        try:
            connectors = hardware.drm_connectors()      # one reading for the mode and for the watch below: they never disagree
        except Exception:
            connectors = []
        screen = screenmode.prepare(self.extra_args, self.rundir, self.mpv_bin, sysfs=connectors, log=log)
        args += screen
        # The renderer (D95): mctl-render where the owner chose it, run by a supervisor in this process; it comes back
        # here only to fall back, and then this process becomes classic mpv as always.
        from . import renderer
        use, detail, why = renderer.chosen(self.rundir, self.extra_args, windowed)
        if use == "new":
            why = renderer.serve(self, screen, detail, log)
        if why:
            renderer.fallback(self.rundir, detail, why, log)
            # mctl-render killed leaves its socket behind: the opener below would take that old file for mpv's and open
            # it, and mpv's own new one would stay owner-only, out of the panel's reach (the soak of 2026-10-30)
            if os.path.exists(self.socket_path):
                os.unlink(self.socket_path)
            if use == "new" and watch_screen:
                # mctl-render fell back only for want of a screen (the projector warms up after the Pi boots): a screen that
                # comes later ends this process once, and systemd starts the service by its normal path
                try:
                    if latescreen.no_screen_fallback(why, hardware.drm_connectors()):
                        watch_screen(log)
                except Exception as e:
                    log("nxlx-player: renderer: a screen that comes later is not watched for (%s)" % e)
        if use != "new" and watch_screen and latescreen.classic_without_screen(self.extra_args, connectors):
            # classic mpv is what this node draws with, and there is no screen yet (the usual order at a show): the same
            # watch, so that the screen gets its mode, the picture and a true report when it comes
            watch_screen(log, classic=True)
        # mpv creates its socket owner-only (0600) whatever the umask, so the web panel (another user, same
        # group) could not reach it. A short-lived helper waits for the NEW socket and opens it to the group.
        detach_socket_opener(self.socket_path)
        try:
            os.execvp(args[0], args)
        except FileNotFoundError:
            raise PlayerError("mpv not found; install it (sudo apt install mpv)")

    def _spawn(self, audio_device=None, windowed=False):
        if os.path.exists(self.socket_path):
            os.unlink(self.socket_path)
        args = self.mpv_command(audio_device, windowed)
        try:
            proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, start_new_session=True)
        except FileNotFoundError:
            raise PlayerError("mpv not found; install it (sudo apt install mpv)")
        self._proc = proc
        self.ipc.patient_until = time.monotonic() + START_GRACE     # a player that is coming up is given time to answer
        self._own_start = True                                      # its first pid is a fresh process's: nothing to widen (_note_pid)
        with open(self.pid_path, "w") as f:
            f.write(str(proc.pid))
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise PlayerError("mpv exited immediately (code %s)" % proc.returncode)
            if self.is_running():
                return
            time.sleep(0.1)
        proc.terminate()
        raise PlayerError("mpv did not become ready")

    def play(self, paths, loop=True, audio_device=None, windowed=False, spawn=True, ending=None, image_seconds=None, fade=None, style="crossfade"):
        """Play `paths` (see _play). A shader source that was on is taken off first: it draws in place of the
        picture, so it must never stay over a clip.

        `fade`: seconds of a crossfade drawn by the renderer itself, where the player is mctl-render with two video
        layers (`crossfades`, D98). Only from a clip to one clip: out of a generator or a live input, into a list,
        on classic mpv, or when the renderer refuses, this is a cut (the plain load below), never a black screen.
        `style`: "crossfade", or a wipe's or a slide's name, which the renderer draws the same way (`moves`, D111).
        Without `fade` nothing here differs from before."""
        with self._lock:
            from_clip = self.fades_from_clip()
            # Out of a program of the renderer's own (D130): its generator is the outgoing layer's picture and goes on
            # drawing to the end of the fade, so the source is not taken off first; the renderer frees it with the layer.
            # The panel asks for this since its slice 3 (Api._layered_fade): D71's still is no longer taken out of a shader.
            from_program = fade is not None and not from_clip and self._from_program()
            # a second guard: the panel asks first (Api._layered_fade) and takes D71's still out of a live input
            self.fade_refused = "" if (from_clip or from_program) else "not from a plain clip (a generator or a live input)"
            if from_program:
                if self._crossfade(paths, loop, ending, fade, style):
                    self._forget_source()
                    return None
                # refused: nothing changed on the screen, and the cut below is the plain load (it takes the program off)
            self._end_source()
            self._pipe, self._pipe_gone = False, None
            if fade is not None and from_clip and self._crossfade(paths, loop, ending, fade, style):
                return None
            return self._play(paths, loop, audio_device, windowed, spawn, ending, image_seconds)

    def _from_program(self):
        """A program of the renderer's own is what plays (a generator in the front layer) and the renderer fades out of
        one (D130). Takes the player's lock; asks the player."""
        self._check_source()
        return (self._source is not None and is_program(self._source) and self._source_pid == self._seen_pid
                and self.fades_native())

    def _forget_source(self):
        """The program that was the outgoing picture of a fade is the renderer's to free: this side lets go of it and
        of the carrier under it, without clearing the slot (the front layer is the clip that came in)."""
        self.source_epoch += 1
        self._source = self._carrier = None
        self._native_loaded[0] = None
        try:
            self._push_shaders()
            self._apply_fbo()
        except PlayerError:
            pass

    def fade_to_program(self, path, seconds, style="crossfade", epoch=None, spawn=False, standin=None):
        """Fade from what is on the screen (a clip, or another program) into the program file `path`, drawn by the renderer
        itself (D130: `mctl-fade-to-program`): the program is built into the idle layer's generator, and the fade begins
        when its first picture is drawn, both sides moving. `style`: "crossfade" or a wipe's or a slide's name. With
        `epoch`, only if nothing else has been played since it was handed out (None is returned and nothing changes).
        Returns the new epoch. Raises PlayerError where the renderer cannot or would not, with nothing changed on the
        screen: a GPU's refusal is also written down for native_verdict, and the caller shows the words (a fade that was
        running has by then ended on its incoming side: the renderer's documented deviation, D98). `standin` is the name
        the shader engine gives the picture in place of the blank clip's path (see path_now). Asked by the panel since its
        slice 3 (the shader engine, for a shader pad with a Mix transition chosen)."""
        with self._lock:
            if epoch is not None and epoch != self.source_epoch:
                return None
            if not self.is_running():
                if not spawn:
                    raise PlayerError("player service is not running (systemctl start nxlx-player)")
                self._spawn(None, False)
            self._check_source()
            if not self.fades_native():
                raise PlayerError("the player cannot fade into a shader")
            if style != "crossfade" and not self.moves():
                raise PlayerError("the player does not draw this transition")
            if not is_program(path):
                raise PlayerError("only the renderer's own programs fade in")
            self._undo_pipe_globals()
            if getattr(self, "_pipe_globals", None):
                raise PlayerError("a live input's settings could not be taken back")
            seconds = max(0.0, min(60.0, float(seconds)))
            tail = [] if style == "crossfade" else [style]
            pid = self.ipc.request("get_property", "pid")
            if self.lists is not None and self.lists.any():
                try:
                    self.lists.touch(self.ipc.direct("get_property", "path"))     # it plays on under the fade (looplist.GRACE)
                except PlayerError:
                    pass
            try:
                self.ipc.request("mctl-fade-to-program", path, seconds, *tail, wait=self.NATIVE_LOAD_WAIT)
            except PlayerError as e:
                message = str(e)
                message = message[5:] if message.startswith("mpv: ") else message
                if message.startswith("the GPU refused") or message == "invalid parameter":
                    self._native_verdicts[path] = ("refused", message)
                    raise PlayerError(message)
                # No word (the socket timed out), or the renderer said it did not build in time or that the layer was
                # ended: the renderer may have taken the program all the same. It is asked; if it holds it, this is a
                # success. If it does not, the slot is held to be unknown, so the next push or value loads this side's
                # source again (and what the renderer holds is replaced by what this side believes).
                if message in ("the layer was ended before the load took effect", "the renderer did not build the program in time"):
                    raise PlayerError(message)          # the renderer's own word: nothing took effect
                if not self._program_in_slot(path):
                    self._native_loaded[0] = None
                    raise PlayerError(message)
            self._pipe, self._pipe_gone = False, None
            self._source, self._source_pid = path, pid
            self._standin = standin
            self._carrier = None            # the program is the layer's picture: no blank clip is drawn over for it
            self._native_loaded[0] = (path, pid)
            self._native_verdicts[path] = ("ok", "")
            self.fade_refused = ""
            self.source_epoch += 1
            return self.source_epoch

    def _program_in_slot(self, path):
        """The renderer says the program file `path` is source 1's generator now (asked after a fade whose answer was lost)."""
        try:
            rows = self.ipc.request("get_property", "mctl-shaders")
            return any(isinstance(r, dict) and r.get("source") == 1 and r.get("slot") == 0 and r.get("path") == path
                       and r.get("state") not in (None, "off") for r in rows)
        except (PlayerError, TypeError, AttributeError):
            return False

    _standin = None                 # the name the shader engine gave a program that is the front layer's picture, with no clip

    def _standin_up(self):
        """A program of the renderer's own is the picture and no blank clip is loaded under it (the New renderer, D130)."""
        return (self._source is not None and self._carrier is None and self._standin is not None and not self._pipe
                and self._source_pid is not None and self._source_pid == self._seen_pid)

    def path_now(self):
        """mpv's `path` of the picture on the screen. Where a program of the renderer's own is the picture and its layer
        holds no clip (idle), that is the stand-in name the shader engine gave the program, which the panel's checks
        (is it a shader that plays?) read as the carrier's path on classic. Raises PlayerError where `path` cannot be read."""
        try:
            path = self.ipc.request("get_property", "path")
        except PlayerError:
            if self._standin_up():
                return self._standin
            raise
        return self._standin if path is None and self._standin_up() else path

    def fades_from_clip(self):
        """True when what this side loaded last is a plain clip: no generator (its shader and carrier), no live
        input's pipe. Only then does the renderer's crossfade apply (D98); out of the others a crossfade takes D71's
        still on every player, which keeps D62's hand-over of the NDI pipe as it was. Asks the player nothing and
        takes no lock (a status reads it; three plain fields, each set under the player's lock by whoever loads)."""
        return not self._pipe and self._source is None and self._carrier is None

    _layers_seen = None             # (pid, True or False): does that player process mix two video layers (D98)
    _moves_seen = None              # (pid, True or False): does that player process draw the wipes and slides (D111)
    _gens_seen = None               # (pid, True or False): do source 1's layers hold generators, with a fade into a program (D130)
    fade_refused = ""               # why the last crossfade asked of the renderer became a cut, for the log

    def crossfades(self, ask=True):
        """True if the player that answers now is mctl-render with two video layers, which draws a crossfade itself
        (D98). Asked once per player process (its pid, as the last word with it gave it): classic mpv answers
        "property not found" and keeps D71's still. A player that does not answer is asked again next time. With
        `ask` False, only what is known already (for a status, which asks the player nothing). The same answer says
        whether it draws the wipes and the slides (`moves`, D111), so that is noted too: one request, both answers,
        and a status after a give-up does not show the still's reason for a wipe the renderer would draw."""
        known, pid = self._layers_seen, self._seen_pid
        if known is not None and known[0] == pid:
            return known[1]
        if not ask:
            return False
        try:
            if pid is None:
                pid = self._note_pid(self.ipc.request("get_property", "pid"))
            state = self.ipc.request("get_property", "mctl-render")
        except PlayerError as e:
            if str(e).startswith("mpv: ") and pid is not None:
                self._layers_seen = (pid, False)        # mpv's own refusal: this player has no layers
                self._moves_seen = (pid, False)         # and draws no wipes of its own
                self._gens_seen = (pid, False)          # and no generator in a layer
            return False
        layers = state.get("layers") if isinstance(state, dict) else None
        ok = isinstance(layers, int) and not isinstance(layers, bool) and layers >= 2
        self._layers_seen = (pid, ok)
        self._moves_seen = (pid, isinstance(state, dict) and state.get("moves") is True)
        # a renderer that holds a generator in each layer AND has the command that fades into one (`program-fades` is its
        # count, there from version 0.10.0): a 0.9.0 has the first and not the second
        pf = state.get("program-fades") if isinstance(state, dict) else None
        self._gens_seen = (pid, isinstance(state, dict) and state.get("layer-generators") is True
                           and isinstance(pf, int) and not isinstance(pf, bool))
        return ok

    def shaders_fade(self):
        """True or False once this player process has been asked whether a shader fades in and out (D130: `layer_generators`),
        None before that. Asks nothing: for a status, which shows the Mix card's note about a node that cuts into a shader."""
        known = self._gens_seen
        if known is None or known[0] != self._seen_pid:
            return None
        return bool(known[1])

    def layer_generators(self, ask=True):
        """True if the player that answers now is mctl-render with a generator in each of source 1's video layers and the
        command that fades into a program (D130, `layer-generators` and `program-fades`). Asked once per player process,
        in the same request as `crossfades`; classic mpv, and a renderer before slice 2, answer False. With `ask` False,
        only what is known already."""
        known = self._gens_seen
        if known is not None and known[0] == self._seen_pid:
            return known[1]
        if not ask:
            return False
        self.crossfades()
        known = self._gens_seen
        return bool(known and known[0] == self._seen_pid and known[1])

    def fades_native(self, ask=True):
        """True when a shader may be faded into or out of by the renderer itself (D130): it holds a generator in each
        layer, and neither side is a live input's pipe (NDI and capture keep D62's hand-over and with it D71's still).
        The panel chooses with this since slice 3: a shader on the screen no longer makes it false."""
        return not self._pipe and self.layer_generators(ask)

    _stage_seen = None              # (pid, None or {"slots", "side"}): does that player process have the graphics stage (D129)

    def graphics_stage(self, ask=True):
        """{"slots": n, "side": s} if the player that answers now is a mctl-render with the graphics stage (D129, slice 3:
        its `graphics` and `graphics-side`, there from version 0.11.0), else None: classic mpv answers "property not
        found", and a renderer from before answers without the keys. Asked once per player process, as `crossfades`; a
        player that does not answer raises PlayerError (that is not "no stage") and is asked again next time. With `ask`
        False, only what is known already. The text
        and logos are drawn by the renderer's GPU where this says yes, and by mpv's overlays (still, with stepped fades
        and typing) where it says None."""
        known, pid = self._stage_seen, self._seen_pid
        if known is not None and known[0] == pid:
            return known[1]
        if not ask:
            return None
        try:
            if pid is None:
                pid = self._note_pid(self.ipc.request("get_property", "pid"))
            state = self.ipc.request("get_property", "mctl-render")
        except PlayerError as e:
            if str(e).startswith("mpv: ") and pid is not None:
                self._stage_seen = (pid, None)      # mpv's own refusal: classic, and it says so
                return None
            raise                                   # no reply: not "no stage" (the caller keeps what it knew)
        n = state.get("graphics") if isinstance(state, dict) else None
        side = state.get("graphics-side") if isinstance(state, dict) else None
        ok = all(isinstance(v, int) and not isinstance(v, bool) for v in (n, side)) and n >= 1 and side >= 64
        stage = {"slots": n, "side": side} if ok else None
        self._stage_seen = (pid, stage)
        return stage

    def graphic(self, what, slot, *args):
        """One command of the renderer's graphics stage (mctl-render's `mctl-graphic`): load, set, show, hide, replay or
        clear, on slot 1 to 8. Raises PlayerError, with the renderer's words when it refused."""
        return self.ipc.request("mctl-graphic", what, int(slot), *args)

    def moves(self, ask=True):
        """True if the player that answers now draws the wipes and the slides itself, as the same stage as the crossfade
        (D111): mctl-render's `moves`. Asked once per player process, as `crossfades`; classic mpv and a mctl-render from
        before that keep D71's still. With `ask` False, only what is known already."""
        known, pid = self._moves_seen, self._seen_pid
        if known is not None and known[0] == pid:
            return known[1]
        if not ask:
            return False
        try:
            if pid is None:
                pid = self._note_pid(self.ipc.request("get_property", "pid"))
            state = self.ipc.request("get_property", "mctl-render")
        except PlayerError as e:
            if str(e).startswith("mpv: ") and pid is not None:
                self._moves_seen = (pid, False)
            return False
        ok = isinstance(state, dict) and state.get("moves") is True
        self._moves_seen = (pid, ok)
        return ok

    # ---- sources 2 to N (D101) -----------------------------------------------------------------------------------------
    # mctl-render plays other clips beside the player's own picture (source 1), each on a source of its own, which the
    # mapping shows on the surfaces that name it. Everything else in this class is source 1, as before.
    MAX_SOURCES = 8
    _sources_seen = None            # (pid, n): how many sources that player process has

    def sources(self, ask=True):
        """How many sources the player has: mctl-render's `sources`, 1 on classic mpv (which answers "property not
        found") or a player that does not say. Asked once per player process, as `crossfades`; with `ask` False only
        what is known already."""
        known, pid = self._sources_seen, self._seen_pid
        if known is not None and known[0] == pid:
            return known[1]
        if not ask:
            return 1
        try:
            if pid is None:
                pid = self._note_pid(self.ipc.request("get_property", "pid"))
            state = self.ipc.request("get_property", "mctl-render")
        except PlayerError as e:
            if str(e).startswith("mpv: ") and pid is not None:
                self._sources_seen = (pid, 1)
            return 1
        n = state.get("sources") if isinstance(state, dict) else None
        if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= self.MAX_SOURCES:
            n = 1
        self._sources_seen = (pid, n)
        return n

    def _source_ok(self, source):
        if isinstance(source, bool) or not isinstance(source, int) or not 2 <= source <= self.sources():
            raise PlayerError("this player has no source %s (it has %d)" % (source, self.sources()))

    def play_to(self, source, paths, ending="loop", image_seconds=None):
        """Play `paths` on source `source` (2 to N). A cut: the crossfade is source 1's alone in this step. `ending`
        as for play ("hold" keeps the last frame). The source plays with no sound."""
        if ending not in ENDINGS:
            raise PlayerError("ending must be one of " + ", ".join(ENDINGS))
        self._source_ok(source)
        files = expand_media(paths)
        if not files:
            raise PlayerError("no playable files found")
        single = len(files) == 1
        shows = "inf" if single or image_seconds is None else max(0.1, min(3600.0, float(image_seconds)))
        opts = "keep-open=%s,image-display-duration=%s" % ("yes" if ending == "hold" else "no", shows)
        target = self._list_for(files, ending)
        if target is not None:
            try:
                self.ipc.direct("mctl-source", source, "loadfile", target, "replace", opts + "," + looplist.QUEUE)
            except PlayerError:
                target = None               # a renderer that refuses it: the clip itself, as always
        if target is None:
            target = files[0]
            first = True
            for f in files:
                self.ipc.request("mctl-source", source, "loadfile", f, "replace" if first else "append", opts)
                first = False
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            try:
                if self.ipc.direct("mctl-source", source, "get_property", "path") == target:
                    break
            except PlayerError:
                pass
            time.sleep(0.05)
        looping = ending == "loop"
        self.ipc.request("mctl-source", source, "set_property", "pause", False)
        self.ipc.request("mctl-source", source, "set_property", "loop-file", "inf" if (looping and single) else "no")
        self.ipc.request("mctl-source", source, "set_property", "loop-playlist", "inf" if (looping and not single) else "no")

    def stop_source_clip(self, source):
        """Stop source `source`'s clip only (2 to N): a generator is about to be its picture (D106 step d)."""
        self._source_ok(source)
        self.ipc.request("mctl-source", source, "stop")

    def stop_source(self, source):
        """Stop source `source` (2 to N): it is idle, and costs nothing again. Its effects come off with it (D106).
        Source 1's Stop is another rule: the performer's leaves its FX on (D165, see `clear`)."""
        self._source_ok(source)
        self.ipc.request("mctl-source", source, "stop")
        self.chain_clear(source)

    # ---- the chains of effects (D106 step b) -------------------------------------------------------------------------
    CHAIN_SLOTS = 3

    def chain_slots(self, source, generator=False):
        """The slots a chain may use on `source`: 2 and 3 on source 1 (slot 1 is the effect of mctl/effects.py), 1 to 3
        on sources 2 to N; with `generator`, slot 0 too on sources 2 to N (D106 step d: source 1's generator is the
        shader engine's own)."""
        if source == 1:
            return (2, 3)
        return (0, 1, 2, 3) if generator else (1, 2, 3)

    def _chain_ok(self, source, slot):
        if isinstance(source, bool) or not isinstance(source, int) or not 1 <= source <= self.sources():
            raise PlayerError("this player has no source %s (it has %d)" % (source, self.sources()))
        if isinstance(slot, bool) or not isinstance(slot, int) or slot not in self.chain_slots(source, True):
            raise PlayerError("source %d has no slot %s for an effect (it has %s)" % (source, slot, ", ".join(map(str, self.chain_slots(source, True)))))
        if not self.native_chains():
            raise PlayerError("a chain of effects needs the New renderer")

    def _chain_alive(self):
        """Forget what a player process that is gone held (its successor holds nothing)."""
        pid = self._seen_pid
        for key in [k for k, v in self._chain.items() if v[1] != pid]:
            del self._chain[key]

    def chain_put(self, source, slot, path):
        """Put the effect's program file `path` in `slot` of `source`. Returns ("ok" | "refused", message): a program
        the GPU refuses leaves the one that was there on."""
        with self._lock:
            self._chain_ok(source, slot)
            self._note_pid(self.ipc.request("get_property", "pid"))
            self._chain_alive()
            try:
                self.ipc.request("mctl-shader", "load", source, slot, path, wait=self.NATIVE_LOAD_WAIT)
            except PlayerError as e:
                message = str(e)
                message = message[5:] if message.startswith("mpv: ") else message
                if message.startswith("the GPU refused") or message == "invalid parameter":
                    return "refused", message
                # no word (a slow build): not a refusal; the slot is found again by its path (chain_values)
                self._chain.pop((source, slot), None)
                return "unknown", message
            self._chain[(source, slot)] = (path, self._seen_pid)
            return "ok", ""

    def _chain_there(self, source, slot, path):
        """Whether mctl-render says `slot` of `source` holds the program file `path` (after a load that had no word)."""
        try:
            rows = self.ipc.request("get_property", "mctl-shaders")
            return any(isinstance(r, dict) and r.get("source") == source and r.get("slot") == slot and r.get("path") == path for r in rows)
        except (PlayerError, TypeError):
            return False

    def chain_values(self, source, slot, values, path=None):
        """New values for the effect in `slot` of `source`, set while it plays (nothing compiled); with `path`, only
        while that program is the one there. True if it was done."""
        with self._lock:
            self._chain_ok(source, slot)
            self._chain_alive()
            have = self._chain.get((source, slot))
            if have is None and path is not None and self._chain_there(source, slot, path):
                have = self._chain[(source, slot)] = (path, self._seen_pid)
            if have is None or (path is not None and have[0] != path):
                return False
            self.ipc.request("mctl-shader", "set", source, slot, values)
            return True

    def chain_clear(self, source, slot=None):
        """Take the effect in `slot` of `source` off (every slot of it without `slot`). True if one was on, as this
        side knew it or as the renderer said. The clear is sent for every slot asked whatever this side's record
        holds: after a load that had no word (a slow build) the renderer may hold an effect this side does not know
        of, and Stop and Off must take it off all the same (the review of #168)."""
        with self._lock:
            self._chain_alive()
            slots = [slot] if slot is not None else list(self.chain_slots(source, True))
            try:
                rows = self.ipc.request("get_property", "mctl-shaders")
                there = {(r.get("source"), r.get("slot")) for r in rows if isinstance(r, dict) and r.get("state") not in (None, "off")}
            except (PlayerError, TypeError, AttributeError):
                there = set()
            had = False
            for k in slots:
                had = (self._chain.pop((source, k), None) is not None) or ((source, k) in there) or had
                try:
                    self.ipc.request("mctl-shader", "clear", source, k)
                except PlayerError:
                    pass
            return had

    def chain_state(self):
        """{(source, slot): path} of the effects in the chains now (the player's own record; asks nothing)."""
        with self._lock:
            self._chain_alive()
            return {k: v[0] for k, v in self._chain.items()}

    def sources_state(self):
        """[{"source", "idle", "path", "height", "pause", "drawn"}] for sources 1 to N; on classic mpv, or a player
        that does not answer, the one source the status knows of. Asks the player."""
        if self.sources() > 1:
            try:
                rows = self.ipc.request("get_property", "mctl-sources")
            except PlayerError:
                rows = None
            if isinstance(rows, list):
                out = []
                for r in rows[:self.MAX_SOURCES]:
                    if not isinstance(r, dict):
                        continue
                    h = r.get("height")
                    out.append({"source": r.get("source") if isinstance(r.get("source"), int) else len(out) + 1,
                                "idle": r.get("idle") is True, "path": r.get("path") if isinstance(r.get("path"), str) else None,
                                "height": h if isinstance(h, int) and not isinstance(h, bool) else None,
                                "pause": r.get("pause") is True,
                                "drawn": r.get("drawn") if isinstance(r.get("drawn"), int) else 0})
                return out
        try:
            path = self.ipc.request("get_property", "path")
        except PlayerError:
            path = None
        return [{"source": 1, "idle": path is None, "path": path if isinstance(path, str) else None, "height": None,
                 "pause": False, "drawn": 0}]

    def _crossfade(self, paths, loop, ending, seconds, style="crossfade"):
        """The renderer's crossfade into one clip (D98), or its wipe or slide (D111): it loads the clip into its idle
        layer, which is what this side speaks to from then on, and draws the two pictures itself, once a vblank, from
        the clip's first frame. True if it took it; False, with nothing changed, where it cannot or would not (then the
        caller cuts)."""
        ending = ending or ("loop" if loop else "stop")
        files = expand_media(paths)
        if ending not in ENDINGS or len(files) != 1:
            self.fade_refused = "the new renderer fades into one clip only"
            return False
        if not (self.crossfades() if style == "crossfade" else self.moves()):
            self.fade_refused = "the player does not draw two layers"
            return False
        self._undo_pipe_globals()
        if getattr(self, "_pipe_globals", None):
            # a live input's narrowing is still on: only a load into that same layer takes it back
            self.fade_refused = "a live input's settings could not be taken back"
            return False
        path = files[0]
        target = self._list_for(files, ending)
        opts = "keep-open=%s,image-display-duration=inf" % ("yes" if ending == "hold" else "no")
        tail = [] if style == "crossfade" else [style]
        seconds = max(0.0, min(60.0, float(seconds)))
        if self.lists is not None and self.lists.any():
            try:
                self.lists.touch(self.ipc.direct("get_property", "path"))         # it plays on under the fade (looplist.GRACE)
            except PlayerError:
                pass
        if target is not None:
            try:
                self.ipc.direct("mctl-crossfade", target, seconds, opts + "," + looplist.QUEUE, *tail)
            except PlayerError:
                target = None               # a renderer that refuses it: the clip itself, as always
        if target is None:
            target = path
            try:
                self.ipc.request("mctl-crossfade", path, seconds, opts, *tail)
            except PlayerError as e:
                self.fade_refused = str(e)
                return False
        self.fade_refused = ""
        self._wait_for_path(target)
        self.ipc.request("set_property", "pause", False)
        self.ipc.request("set_property", "loop-file", "inf" if ending == "loop" else "no")
        self.ipc.request("set_property", "loop-playlist", "no")
        return True

    def _play(self, paths, loop=True, audio_device=None, windowed=False, spawn=True, ending=None, image_seconds=None):
        """Play `paths` (a list plays as a playlist). `ending` says what happens at the end: "loop" (the clip, or the
        whole list), "stop" (black, player idle), "next" (a list goes on and stops after the last clip) or "hold"
        (the last frame stays on screen). Without `ending`, `loop` picks "loop" or "stop" as before.
        `image_seconds` is how long each image stays up in a list of images (a slideshow); a single image stays until
        something else is played."""
        ending = ending or ("loop" if loop else "stop")
        if ending not in ENDINGS:
            raise PlayerError("ending must be one of " + ", ".join(ENDINGS))
        files = expand_media(paths)
        if not files:
            raise PlayerError("no playable files found")
        if not self.is_running():
            if not spawn:
                raise PlayerError("player service is not running (systemctl start nxlx-player)")
            self._spawn(audio_device, windowed)
        elif audio_device:
            self.ipc.request("set_property", "audio-device", audio_device)
        single = len(files) == 1
        self._undo_pipe_globals()
        # Set before loading: a new file picks these up as it starts.
        self.ipc.request("set_property", "keep-open", "yes" if ending == "hold" else "no")
        self.ipc.request("set_property", "image-display-duration",
                         "inf" if single or image_seconds is None else max(0.1, min(3600.0, float(image_seconds))))
        target = self._list_for(files, ending)
        if target is not None:
            try:
                self.ipc.direct("loadfile", target, "replace", -1, looplist.QUEUE)
            except PlayerError:
                target = None               # a renderer that refuses it: the clip itself, as always
        if target is None:
            target = files[0]
            first = True
            for f in files:
                # "--" style option injection is impossible here: the path is a
                # loadfile argument, never a command line option.
                self.ipc.request("loadfile", f, "replace" if first else "append")
                first = False
        self._wait_for_path(target)
        self.ipc.request("set_property", "pause", False)
        looping = ending == "loop"
        self.ipc.request("set_property", "loop-file", "inf" if (looping and single) else "no")
        self.ipc.request("set_property", "loop-playlist", "inf" if (looping and not single) else "no")

    # What a live input set for the whole player is taken back to: mpv's own defaults (this player starts mpv with
    # none of these on its command line).
    PIPE_DEFAULTS = {"demuxer": "", "cache": "auto", "cache-pause": "yes", "initial-audio-sync": "yes", "demuxer-readahead-secs": 1, "demuxer-max-bytes": "150MiB",
                     "vd": "", "ad": "", "sid": "auto", "ordered-chapters": "yes", "cover-art-auto": "exact", "embeddedfonts": "yes",
                     "audio-delay": 0}

    def _undo_pipe_globals(self):
        """Take back the options a live input set for the whole player. One that could not be taken back is kept
        on the list and tried again before the next thing is loaded."""
        if getattr(self, "_pipe_globals", None):
            left = []
            for k in self._pipe_globals:
                try:
                    self.ipc.request("set_property", k, self.PIPE_DEFAULTS.get(k, 0 if "rawvideo-w" in k or "rawvideo-h" in k else ""))
                except PlayerError:
                    left.append(k)
            self._pipe_globals = left or None

    PIPE_FORMATS = ("yuyv422", "uyvy422", "matroska")

    # The NDI helper's stream with sound is Matroska, read by mpv's own Matroska reader. The helper is the part
    # that could be taken over (it runs a closed library on bytes from the network), and a Matroska stream can name
    # any codec, subtitles, fonts and other files. So for that one load the player is narrowed to what the stream
    # may hold, and everything else in it is left undecoded:
    #   vd / ad: a list of decoders that ends in "-" has no fallback (common/codecs.c, mp_select_decoders, the
    #     same at v0.35.0, v0.37.0 and v0.40.0: a decoder is taken only if it is on the list AND is for the track's
    #     codec, and "-" stops the rest from being added). mpv's reader calls "V_UNCOMPRESSED" the codec
    #     "rawvideo" and "A_PCM/FLOAT/IEEE" with 32 bits "pcm_f32le" (demux/demux_mkv.c, demux/codec_tags.c). A track
    #     of any other codec gets "Failed to initialize a decoder" and is not played.
    #   sid=no: no subtitle track is chosen, so no subtitle decoder and no font of the stream is ever used
    #     (embeddedfonts=no says the second half again).
    #   ordered-chapters=no: chapters that name other files ("segment linking") are not followed.
    #   cover-art-auto=no: a stream that says it has no picture does not make mpv look for a picture file beside
    #     the pipe, in a folder the helper can write to.
    # Already off for everything this player plays (mpv_command): sub-auto, audio-file-auto, access-references.
    # They are set as properties, on every mpv, before the load (a property that mpv refuses refuses the load),
    # and taken back before the next thing is loaded (_undo_pipe_globals), as the pipe's options are on mpv 0.35.
    MKV_ONLY = {"vd": "rawvideo,-", "ad": "pcm_f32le,-", "sid": "no", "ordered-chapters": "no", "cover-art-auto": "no",
                "embeddedfonts": "no"}
    # The sound of the NDI stream may be moved against its picture (ndi.sound_delay_ms, D87: picture and sound can
    # come from two senders, which share no clock; the owner sets it by ear). It is mpv's audio-delay, for that one
    # load. Where mpv takes options with the load (0.38 and later) it goes WITH the load, as the pipe's other
    # options do: it is that file's alone, so the clip that is still playing while the load is on its way is not
    # shifted, and mpv takes it back itself when the file ends (the review of #132). On the older road (mpv 0.35,
    # no options with the load) it is a property of the whole player set a moment before the load, like the
    # pipe's other options there: the outgoing clip's sound is shifted for that moment, and it is taken back
    # before the next thing is loaded. Changed while the source plays (pipe_audio_delay) it is a property on
    # every mpv and is put on the list of what is taken back. A panel that started again under a player it did
    # not set takes it back too (_widen). A clip never plays with it.
    PIPE_DELAY = "audio-delay"
    PIPE_DELAY_SECONDS = (-0.25, 0.5)
    PIPE_WHOLE = tuple(MKV_ONLY) + (PIPE_DELAY,)

    @classmethod
    def pipe_delay(cls, seconds):
        """The delay as mpv is given it: seconds, to the millisecond, held to the bounds; anything else is 0."""
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or seconds != seconds:
            return 0.0
        return round(max(cls.PIPE_DELAY_SECONDS[0], min(cls.PIPE_DELAY_SECONDS[1], float(seconds))), 3)

    def pipe_audio_delay(self, path, seconds):
        """Move the sound of the NDI stream that plays now (the owner changed the delay while listening). True when
        it was set: only while `path` is the pipe that was loaded last, and it was loaded as the stream with sound.
        The delay is then on the list of what is taken back, as at the load."""
        with self._lock:
            if not (self._pipe and self._pipe_path == path and self._pipe_sound):
                return False
            if self.PIPE_DELAY not in (getattr(self, "_pipe_globals", None) or []):
                self._pipe_globals = (getattr(self, "_pipe_globals", None) or []) + [self.PIPE_DELAY]      # taken back before the next load, whatever mpv does itself
            self.ipc.request("set_property", self.PIPE_DELAY, self.pipe_delay(seconds))
            return True

    _pipe_sound = False                     # the pipe that was loaded last is the NDI stream with sound

    @staticmethod
    def pipe_queue(width, height, fps):
        """How much the player may hold of the helper's stream with sound, as mpv writes it ("124MiB").

        mpv's limit (demuxer-max-bytes) is one total for the picture's and the sound's packets together, and when
        it is reached while one of them has nothing waiting, mpv says "Too many packets in the demuxer packet
        queues" and plays on as if that one had ended (demux/demux.c, the same at v0.35.0, v0.37.0 and v0.40.0):
        the sound would cut out. The sound in the pipe trails the picture by a block's length (ndi.MAX_AUDIO_BLOCK,
        a quarter of a second at most), and the player keeps some sound ahead for its device (0.2 s by default),
        and the picture is uncompressed (2 bytes a pixel). So: one second of picture, never under the 32 MiB bare
        frames get, never over 256 MiB."""
        need = 2 * int(width) * int(height) * float(fps)
        return "%dMiB" % max(32, min(256, int(need / (1024 * 1024)) + 1))

    def play_pipe(self, path, width, height, fps, fmt="yuyv422", audio_delay=0.0):
        """Play raw frames from a pipe (a live input read by a separate helper): YUYV from a capture device
        (mctl/capture.py), UYVY from the NDI helper (mctl/ndi.py), whose rate may be a fraction such as 59.94; or,
        with fmt "matroska", the NDI helper's stream of frames and sound (the size and rate are then the stream's),
        whose sound is moved against its picture by `audio_delay` seconds (PIPE_DELAY; bare frames have no sound)."""
        if fmt not in self.PIPE_FORMATS:
            raise PlayerError("unknown pipe format")
        with self._lock:
            self._end_source()
            self._pipe, self._pipe_gone = False, None
            self._play_pipe(path, width, height, fps, fmt, audio_delay)       # raises if the pipe was not loaded: then it is not what plays
            self._pipe, self._pipe_pid, self._pipe_path = True, self.ipc.request("get_property", "pid"), path
            self._pipe_sound = fmt == "matroska"
            self._pipe_since = time.monotonic()

    def _play_pipe(self, path, width, height, fps, fmt="yuyv422", audio_delay=0.0):
        if not self.is_running():
            raise PlayerError("player service is not running (systemctl start nxlx-player)")
        self._undo_pipe_globals()
        opts = {"demuxer": "rawvideo", "demuxer-rawvideo-w": int(width), "demuxer-rawvideo-h": int(height),
                "demuxer-rawvideo-mp-format": fmt, "demuxer-rawvideo-fps": int(fps) if fps == int(fps) else round(float(fps), 3), "cache": "no",
                "demuxer-readahead-secs": 0, "demuxer-max-bytes": "32MiB"}
        if fmt == "matroska":
            # The NDI helper's stream with sound (mctl/ndi.py): Matroska that says its own size, rate and times, read
            # by mpv's own reader, named so that mpv does not spend time guessing. Sound goes the way every clip's
            # does: this player's device, volume and mute.
            # cache-pause=no: a live source's picture may stand still while its sound goes on (one test picture and
            # a tone; a paused video). mpv would take the missing pictures for a slow network and pause EVERYTHING
            # "for buffering" until a picture came: no sound meanwhile, and afterwards the sound it had kept, as
            # late as the picture stood still, for good (player/playloop.c, handle_update_cache; seen with mpv 0.40
            # on the Pi, 2026-10-12: "Enter buffering", then 12 seconds late after 12 seconds of still).
            # initial-audio-sync=no: mpv does not begin the sound before the picture has reached the time of the
            # first sound ("delaying audio start 0.011000 vs. 0.000000"). A picture that stands never reaches it:
            # on the box (2026-10-12, Test Patterns) the sound device was opened and never given a sample, for
            # as long as the source was shown; the first sound was 11 ms after the picture, and 4.7 s after it
            # when sound was switched on under the source (player/audio.c, audio_start_ao). The times in the
            # stream still decide where each picture goes against the sound; only the wait at the start is gone.
            opts = {"demuxer": "mkv", "cache": "no", "cache-pause": "no", "initial-audio-sync": "no", "demuxer-readahead-secs": 0,
                    "demuxer-max-bytes": self.pipe_queue(width, height, fps), self.PIPE_DELAY: self.pipe_delay(audio_delay)}
            self._pipe_globals = []
            self._pipe_loading = True              # a status poll that meets a new player now must not widen under this load
            try:
                for k, v in self.MKV_ONLY.items():
                    self._pipe_globals.append(k)
                    self.ipc.request("set_property", k, v)
            except PlayerError:
                self._undo_pipe_globals()          # not narrowed: not loaded
                self._pipe_loading = False
                raise
        self.ipc.request("set_property", "keep-open", "no")
        self.ipc.request("set_property", "loop-file", "no")
        self.ipc.request("set_property", "loop-playlist", "no")
        try:        # mpv 0.38 and later take per-file options as the 4th argument of loadfile
            self.ipc.request("loadfile", path, "replace", -1, ",".join("%s=%s" % kv for kv in opts.items()))
        except PlayerError:
            # mpv 0.35 (Raspberry Pi OS Bookworm): set them for the player instead, and undo them on the next play
            self._pipe_globals = (getattr(self, "_pipe_globals", None) or []) + list(opts)
            for k, v in opts.items():
                self.ipc.request("set_property", k, v)
            self.ipc.request("loadfile", path, "replace")
        self._pipe_loading = False
        self.ipc.request("set_property", "pause", False)

    def shuffle(self):
        """Put the current playlist in a random order (the old panel's random player)."""
        self.ipc.request("playlist-shuffle")

    def _wait_for_path(self, path, timeout=3.0):
        """loadfile returns before mpv switches; wait so status() is truthful. `path` as the player says it: a list is
        waited for as the list, or a clip that goes over into its own list would seem to be there at once."""
        ask = self.ipc.direct if self.lists is not None else self.ipc.request
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                if ask("get_property", "path") == path:
                    return
            except PlayerError:
                pass
            time.sleep(0.05)

    def stop(self):
        """Stop playback and end the mpv process."""
        try:
            self.ipc.request("quit")
        except PlayerError:
            pass
        pid = self._pid()
        if pid:
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline and _alive(pid):
                time.sleep(0.05)
            if _alive(pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        if self._proc is not None:
            try:
                self._proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
            self._proc = None
        for p in (self.socket_path, self.pid_path):
            try:
                os.unlink(p)
            except OSError:
                pass

    @property
    def pipe_playing(self):
        """True from a live input's pipe being loaded until anything else is loaded, the screen is cleared or the
        player is another process (it was restarted, by the panel or by itself: the new one never had the pipe;
        a player that does not answer has not said that, and the answer stays what it was).
        Set and cleared under the lock with each load and clear, so it says what this side loaded last and does not
        wait for mpv's own `path` to follow. Api._stop_capture stops the live input's helper by it."""
        with self._lock:
            if not self._pipe:
                return False
            try:
                same = self.ipc.request("get_property", "pid") == self._pipe_pid
            except PlayerError:
                return True         # no answer is no news: one lost question must not make the pipe "not playing" for good
            if not same:
                self._pipe, self._pipe_gone = False, self._pipe_path       # lost to a new mpv, not to another load
            return self._pipe

    def pipe_restarted(self, path):
        """Whether `path` was the pipe on the screen when mpv became another process (it fell and its service
        started a new one, or the panel ended it), and nothing has been loaded or cleared since. The new mpv is
        idle and black; whoever feeds that pipe may load it again. Over as soon as anything is loaded."""
        with self._lock:
            self.pipe_playing                      # the look that notices a new process
            return self._pipe_gone is not None and self._pipe_gone == path

    def pipe_is(self, path):
        """pipe_playing, and the pipe that plays is `path`: the capture input and the NDI input each have a pipe of
        their own, and the one's helper must not be left alone because the other's pipe is what plays."""
        with self._lock:
            return bool(self.pipe_playing) and self._pipe_path == path

    PIPE_OPENING_SECONDS = 5.0

    def pipe_stuck(self, path):
        """Whether mpv has `path` loaded and has NOT opened it: no track, PIPE_OPENING_SECONDS after the load. mpv
        gives the pipe as its `path` from the moment it is told to load it, also while it is still reading the
        beginning of the stream and nothing is on the screen (on the Pi, 2026-10-12, for minutes: a stream mpv
        0.40 would not finish opening). `track-list/count` is 0 for exactly that long and 1 or 2 from "Opening
        done" on (measured there the same day, mpv 0.40 run by hand), for bare frames and for the stream with sound.

        True: stuck. False: mpv has opened it. None: not this pipe, too early to say, or mpv did not answer."""
        with self._lock:
            if not (self.pipe_playing and self._pipe_path == path):
                return None
            if time.monotonic() - getattr(self, "_pipe_since", 0.0) < self.PIPE_OPENING_SECONDS:
                return None
            try:
                n = self.ipc.request("get_property", "track-list/count")
            except PlayerError:
                return None
            return not (isinstance(n, int) and not isinstance(n, bool) and n >= 1)

    def release_pipe(self, path):
        """Have mpv let go of `path` if that pipe is what was loaded last: its stream is closed and the player is
        idle (black). For a live input whose pipe is one pipe for every source (the NDI input's, root's, never
        unlinked): before the next source is opened the old reader has to be gone, and mpv does not reliably let
        go by itself at the end of a stream (on the Pi, 2026-10-12, it still read the pipe seconds after the
        writer had closed, and a load that never got as far as playing sat on it for minutes). `stop` also ends
        a load that is still opening. mpv answers before it has closed the stream, so mpv is then asked until it
        says it is idle (`idle-active`: no file is loaded or being opened), for RELEASE_SECONDS at most. That is
        the panel's own confirmation; the helper has a second one, which needs no word of mpv's: it sees the pipe
        without a reader before it lets the next writer through (ndi.Service._clear_pipe). Once mpv is idle the panel's record says so too (`pipe_playing` is False): if the open
        that follows fails, the record must not go on saying that the pipe plays while the screen is black.

        Whether mpv holds the pipe is asked of mpv too (its `path`), not only of what this side remembers having
        loaded: a panel that started again remembers nothing while its mpv still reads the pipe.

        Returns True when mpv said it is idle (or is not running, and so holds nothing), False when it did not say
        so in time or did not answer (the caller must not go on to a new writer then), None when mpv does not have the pipe and nothing
        was done."""
        with self._lock:
            held = bool(self._pipe and self._pipe_path == path)
            if not held:
                try:
                    held = self.ipc.request("get_property", "path") == path
                except PlayerError:
                    held = False                # idle (no path to give) or down: either way it has no pipe
            if not held:
                return None
            end = time.monotonic() + self.RELEASE_SECONDS
            try:
                self.ipc.request("stop")
                while time.monotonic() < end:          # looked at before each question: one that is slow is the last
                    if self.ipc.request("get_property", "idle-active") is True:
                        self._pipe, self._pipe_gone = False, None      # mpv is idle: no pipe plays, whatever is loaded next
                        return True
                    time.sleep(0.02)
                return False
            except PlayerError as e:
                # No answer is not "let go": a player that is busy (stuck on the stream) answers late or not at
                # all and still has the pipe. Only a player that is not there (nothing listens on its socket: the
                # one error Ipc.request gives these words) holds nothing. Not is_running(): that asks over the
                # same socket and would take a player that is silent for one that is gone.
                if str(e) == self.NOT_RUNNING:
                    self._pipe, self._pipe_gone = False, None
                    return True
                return False

    RELEASE_SECONDS = 1.5
    NOT_RUNNING = "player is not running"

    def quit(self):
        """End the mpv process (the service's unit starts a new one). What was loaded goes with it."""
        with self._lock:
            # the panel ends mpv itself: for a live input that was on the screen it is a restart like any other
            self._pipe_gone, self._pipe = (self._pipe_path if self._pipe else None), False
            if self._source is not None or self._carrier is not None:      # as _check_source does when it notices by itself
                self._source = self._carrier = None
            self.source_epoch += 1          # the screen has changed hands: a rotation's next change is not for this one
            with self._pid_lock:
                self.clears += 1            # and an effect that waits to go on is not for the next player
                self.cleared_by = "restart"
                self._new_expected = self._seen_pid is not None
            try:
                self.ipc.request("quit")
            except PlayerError:
                # The player did not take the quit (it does not answer): the same mpv may live on, and no new one
                # is on its way by this call. Left armed, the next restart that nobody asked for would pass as
                # this one, and a wish made before that crash would land after it.
                with self._pid_lock:
                    self._new_expected = False
                raise

    def _pid(self):
        try:
            with open(self.pid_path) as f:
                return int(f.read().strip())
        except (OSError, ValueError):
            return None

    # --- controls --------------------------------------------------------
    def _set(self, name, value):
        self.ipc.request("set_property", name, value)

    def pause(self, paused=None):
        if paused is None:
            paused = not self.ipc.request("get_property", "pause")
        self._set("pause", bool(paused))
        return bool(paused)

    def seek(self, seconds):
        self.ipc.request("seek", float(seconds), "relative")

    def seek_to(self, seconds):
        """Jump to an absolute position in the current clip."""
        self.ipc.request("seek", max(0.0, float(seconds)), "absolute")

    def playlist_step(self, forward):
        """Next or previous clip in the playlist. Returns False when there is nothing in that direction."""
        count = self.ipc.request("get_property", "playlist-count") or 0
        pos = self.ipc.request("get_property", "playlist-pos")
        if count <= 1 or pos is None or pos < 0:
            return False
        looping = self.ipc.request("get_property", "loop-playlist") not in (False, "no", None)
        if forward and pos >= count - 1 and not looping:
            return False
        if not forward and pos <= 0 and not looping:
            return False
        self.ipc.request("playlist-next" if forward else "playlist-prev", "force")
        return True

    def speed(self, factor):
        self._set("speed", min(4.0, max(0.1, float(factor))))

    def volume(self, percent):
        self._set("volume", min(130.0, max(0.0, float(percent))))

    def clear(self, why="stop"):
        """Stop the current clip but keep the player service and window alive. The loop settings go back to off, so
        an idle player does not report the last clip's looping (the panel's Loop button read "on" with nothing
        playing, seen on the Pi after the test pattern); every play sets them again. `why` is what cleared it. "stop"
        (the Stop of the transport, D165) leaves the effect and source 1's chain as they are, so the next thing played
        comes up with the same FX; nothing is drawn for them while nothing plays (classic mpv has no video to filter,
        and the New renderer shows an idle source 1 black and runs no effect: the review of #168). Any other `why`
        ("cleared": a shader taken off the screen) takes the effect off with the picture it was over, and its record
        then says so (see effect_ended)."""
        with self._lock:
            self._pipe, self._pipe_gone = False, None
            self.clears += 1
            self.cleared_by = why
            try:
                self.ipc.request("stop")
            finally:
                self._end_source()      # also when the player is down: the screen has changed hands either way
                if why != "stop":
                    self._end_effect(why)
                    if self.native_chains():
                        self.chain_clear(1)     # source 1's chain (D106 step b) comes off with its effect (never asked of classic)
            self.ipc.request("set_property", "loop-file", "no")
            self.ipc.request("set_property", "loop-playlist", "no")

    def screenshot(self, path, quality=60, with_text=True):
        """Save what the player is showing right now as a JPEG. With `with_text` it is the whole window (brightness,
        size, on-screen text and pictures such as QR codes); without, only the video, so nothing drawn on top of it
        can be read from the snapshot. Takes about 0.7 s at 2560x1440 on a Pi 4."""
        self._set("screenshot-format", "jpg")
        self._set("screenshot-jpeg-quality", int(quality))
        self.ipc.request("screenshot-to-file", path, "window" if with_text else "video")

    def still(self, path, kind="window"):
        """Save the whole window as it is now (the picture with its effect, mapping and brightness, and what is
        drawn over it) into `path` as a PNG whose rows are plain bytes: no compression and no row filter, so the
        player does not spend time packing it and Python can read it with a few copies (mctl/transitions.py). The
        file's ending says PNG to the player; `path` may be a file that exists, which is then written over.
        With `kind` "video" it is the clip's own picture at its own size instead (with its effect and its
        brightness, without anything drawn over it and without the bars beside it; D89): see `video_place` for
        when that is the screen."""
        self._set("screenshot-high-bit-depth", False)
        self._set("screenshot-png-compression", 0)
        self._set("screenshot-png-filter", 0)
        # mctl-render's libmpv draws the window at the inside size with no mapping in it, so "window" there would not be the
        # screen: it is asked for the final picture at the screen's size instead, whatever size the final pass draws (D108).
        window = "mctl-screen" if self.crossfades() else "window"
        self.ipc.request("screenshot-to-file", path, "video" if kind == "video" else window)

    def video_place(self, screen):
        """Where the clip's own picture lies on a screen of `screen` (width, height), when a still of it at its own
        size (`still(kind="video")`) laid there at that place would be what the screen shows: ((x, y, width,
        height) on the screen, (width, height) of the clip's picture). None when it would not be, or the player
        cannot say: the projection mapping is shown (a still of the clip has no mapping in it), a generator plays
        (its picture is drawn at the screen's size), the picture is turned, moved or made larger than fits (part
        of it would be cut off on the screen), it has another shape than its place, or it is not smaller than the
        screen (a still of the window costs no more then)."""
        if self._mapping_mode or self._source is not None:
            return None
        if self._effect is not None and is_program(self._effect):
            return None             # the New renderer's own effect (D106): its still is of its own picture, the window
        try:
            box = self.ipc.request("get_property", "osd-dimensions")
            try:
                clip = self.ipc.request("get_property", "video-out-params")
            except PlayerError:
                clip = None
            if not isinstance(clip, dict):
                clip = self.ipc.request("get_property", "video-params")
            moved = [self.ipc.request("get_property", p) for p in ("video-zoom", "video-pan-x", "video-pan-y", "video-rotate")]
        except PlayerError:
            return None
        if not (isinstance(box, dict) and isinstance(clip, dict)):
            return None
        number = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        if not all(number(v) for v in moved) or moved[0] > 0 or moved[1] or moved[2] or moved[3] % 360:
            return None
        if clip.get("rotate", 0) not in (0, None):
            return None
        sw, sh = screen
        try:
            if (int(box["w"]), int(box["h"])) != (sw, sh):
                return None
            ml, mt, mr, mb = (int(box[k]) for k in ("ml", "mt", "mr", "mb"))
            cw, ch = int(clip.get("dw") or clip["w"]), int(clip.get("dh") or clip["h"])
        except (KeyError, TypeError, ValueError):
            return None
        pw, ph = sw - ml - mr, sh - mt - mb
        if min(ml, mt, mr, mb) < 0 or pw <= 0 or ph <= 0 or cw <= 0 or ch <= 0 or cw * ch >= sw * sh:
            return None
        if abs(cw * ph - ch * pw) > 0.01 * cw * ph:
            return None
        return (ml, mt, pw, ph), (cw, ch)

    def osd_size(self):
        """(width, height) of the picture the player is drawing on, in pixels, or None if unknown."""
        try:
            w, h = self.ipc.request("get_property", "osd-width"), self.ipc.request("get_property", "osd-height")
        except PlayerError:
            return None
        return (int(w), int(h)) if isinstance(w, (int, float)) and isinstance(h, (int, float)) and w > 0 and h > 0 else None

    def overlay(self, oid, x, y, width, height, pixels, dw=None, dh=None):
        """Draw a bitmap (raw BGRA, `width` x `height`) over the picture and the on-screen text, at x, y, until
        overlay_remove(oid). The pixels go through a file in the runtime folder that the player reads. With `dw`
        and `dh` the player draws it at that size instead (mpv 0.38 on; an older one refuses: `overlay_scales`)."""
        if not (isinstance(oid, int) and 0 <= oid < 64) or len(pixels) != width * height * 4:
            raise PlayerError("bad overlay")
        path = os.path.join(self.rundir, "overlay-%d.bgra" % oid)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o640)
        with os.fdopen(fd, "wb") as f:
            os.fchmod(f.fileno(), 0o640)          # on the open file: a name swapped for a link cannot redirect it
            f.write(pixels)
        shown = (int(dw), int(dh)) if dw is not None and dh is not None else ()
        self.ipc.request("overlay-add", oid, int(x), int(y), path, 0, "bgra", int(width), int(height), int(width) * 4, *shown)

    def overlay_scales(self, oid):
        """True if this mpv draws an overlay at a size of its own (overlay-add's `dw` and `dh`, mpv 0.38 on); False
        if it refuses them (mpv 0.37 answers "invalid parameter"). Asked with one transparent pixel under `oid`,
        which is taken off again at once: nothing shows, and nothing of ours may be under `oid` when this is asked.
        Raises PlayerError when the player does not answer."""
        try:
            self.overlay(oid, 0, 0, 1, 1, bytes(4), 1, 1)
            took = True
        except PlayerError as e:
            if not str(e).startswith("mpv: "):
                raise                               # no answer at all: nothing learnt
            took = False
        finally:
            try:
                self.overlay_remove(oid)            # also removes the pixel's file
            except PlayerError:
                pass
        return took

    def overlay_remove(self, oid):
        """Take an overlay off, and remove the file overlay() wrote for it: for a QR code those pixels are an access
        code, which must not lie in the runtime folder after it ended. The file goes even if the player does not
        answer (it has read the pixels already or never will)."""
        try:
            self.ipc.request("overlay-remove", oid)
        finally:
            if isinstance(oid, int) and 0 <= oid < 64:
                try:
                    os.unlink(os.path.join(self.rundir, "overlay-%d.bgra" % oid))
                except OSError:
                    pass

    def overlay_file(self, oid, path, width, height):
        """Draw a ready raw BGRA file (width x height, at 0, 0) over the picture until overlay_remove(oid)."""
        self.ipc.request("overlay-add", oid, 0, 0, path, 0, "bgra", int(width), int(height), int(width) * 4)

    def overlay_part(self, oid, path, x, y, offset, width, height, stride, dw=None, dh=None):
        """Draw a part of a raw BGRA file at x, y until overlay_remove(oid): `width` x `height` pixels, the first of
        them `offset` bytes into the file, each row `stride` bytes after the one before. With the stride of the
        whole picture this draws any rectangle of it without writing it anew (a wipe, mctl/transitions.py). The
        file must hold `offset` plus `height` times `stride` bytes: that much the player maps. `dw` and `dh` as for
        `overlay`."""
        shown = (int(dw), int(dh)) if dw is not None and dh is not None else ()
        self.ipc.request("overlay-add", oid, int(x), int(y), path, int(offset), "bgra", int(width), int(height), int(stride), *shown)

    def set_mapping_mode(self, on):
        """While a projection mapping is shown: stretch the picture to the whole screen (the mapping is in screen
        pixels; mpv's final-picture shader only covers the picture's own area, so a letterboxed clip would move every
        surface) and use 8-bit GPU buffers (16-bit ones made the mapping's extra pass drop frames on a Pi 4)."""
        with self._lock:
            self.ipc.request("set_property", "keepaspect", not on)
            self._mapping_mode = bool(on)
            self._apply_fbo()

    def _check_source(self):
        """Forget a shader source that was given to an mpv that has since been restarted: the carrier is gone, so the
        source must go too, and the screen has changed hands."""
        if self._source is None and self._carrier is None:
            return
        try:
            same = self.ipc.request("get_property", "pid") == self._source_pid
        except PlayerError:
            same = False
        if not same:
            self._source = self._carrier = None
            self.source_epoch += 1

    def _check_effect(self):
        """Forget an effect that was given to an mpv that has since been restarted: the new one never had it."""
        if self._effect is None:
            return
        try:
            same = self.ipc.request("get_property", "pid") == self._effect_pid
        except PlayerError:
            same = False
        if not same:
            self._drop_effect("restart")

    def _drop_effect(self, why):
        self._effect, self.effect_ended = None, why
        self.effect_serial += 1

    def _end_effect(self, why):
        """The effect comes off (a player that is down has lost it anyway)."""
        if self._effect is not None:
            self._drop_effect(why)
            try:
                self._push_shaders()
                # Only where the effect was the one reason for the 8-bit buffers: under a mapping or a shader source
                # they stay as they are, and setting the format again makes the player set its renderer up anew.
                if self.effect_8bit and not (self._mapping_mode or self._source):
                    self._apply_fbo()
            except PlayerError:
                pass

    def _apply_fbo(self):
        """8-bit GPU buffers while a mapping or a shader source adds a pass, mpv's own choice otherwise (16-bit ones
        made the mapping's extra pass drop frames on a Pi 4). For an effect only where `effect_8bit` says so: the
        effects engine sets it on the boards that run mpv with its cheap scaling (a Pi 4). There the setting was
        harmless in CI, over a playing and over a frozen clip. With mpv's default scalers (other boards) a
        screenshot right after an effect went on with this setting was black, and a filter has only the picture to
        draw from and goes on in the middle of a clip, so there the buffers are left as they are."""
        self._check_source()
        self._check_effect()
        want = self._mapping_mode or self._source or (self._effect and self.effect_8bit)
        self.ipc.request("set_property", "fbo-format", "rgba8" if want else "auto")

    def set_shaders(self, paths):
        """Use these GLSL user shader files (the projection mapping), or none. The files must be readable by the
        player; they are compiled on the GPU at once. A shader source that is on stays on, in front of them."""
        with self._lock:
            self._mapping_shaders = list(paths)
            self._push_shaders()

    def _push_shaders(self):
        """The player's one shader list, in the order the picture passes them: the source (a generator, in place of
        the picture), the effect (a filter of the picture), the projection mapping (the last stage). The source and
        the effect hook the same stage, and there the order of this list is the order they run in (seen on a real
        mpv in CI, tests/test_pair_gpu.py: the other way round the generator draws over what the effect made). So
        an effect over a source filters the source's picture.
        On the New renderer (D106) a source or an effect may be one of its own program files instead: those go to
        its slots (0 the generator, 1 the effect) and never into the list; classic mpv is never given one."""
        self._check_source()
        self._check_effect()
        mine = [p if p and not is_program(p) else None for p in (self._source, self._effect)]
        self.ipc.request("set_property", "glsl-shaders", [p for p in mine if p] + self._mapping_shaders)
        if self.native_shaders():
            self._native_slot(0, self._source)
            self._native_slot(1, self._effect)
        else:
            self.redraw_paused()

    def redraw_paused(self):
        """Classic mpv only. Over a clip that stands still mpv answers a new shader list by redrawing its cached picture
        ("redraw cached frame"), which never runs the user shaders: an effect that went on, changed or came off was
        not on the screen until the clip played again (seen on a real mpv 0.41 with the probe of this fix; the
        journal's item 2 of "Found" in the effects run saw it on the Pi's 0.40). An exact seek of nothing makes the
        player decode the frame it shows once more and draw it through the new list, the position unchanged. A clip
        that cannot seek (a picture, a live input) has nothing to redraw and the refusal is ignored: its next frame
        is drawn with the list. The New renderer draws its own programs whenever they change and never comes here.
        A paused generator is left alone: on its live carrier a seek moves the clock its picture is drawn from."""
        if self._carrier is not None:
            return
        try:
            if self.ipc.request("get_property", "pause") is not True:
                return
            self.ipc.request("seek", 0, "relative+exact")
        except PlayerError:
            pass

    # ---- the New renderer's own programs (D106) --------------------------------------------------------------------
    _native_seen = None             # (pid, True or False): does that player process run programs of its own
    # mctl-render answers a load once it has built the program, waiting at most 3 seconds for its render thread
    # (ipc.c, shader_command): the panel waits longer than that, so that only the renderer's own word ends it
    NATIVE_LOAD_WAIT = 6.0

    def native_shaders(self, ask=True):
        """True if the player that answers now is mctl-render with programs of its own (its `shaders`), which run a
        generator or an effect with values set while it plays. Asked once per player process, as `crossfades`;
        classic mpv answers "property not found". With `ask` False, only what is known already."""
        known, pid = self._native_seen, self._seen_pid
        if known is not None and known[0] == pid:
            return known[1]
        if not ask:
            return False
        try:
            if pid is None:
                pid = self._note_pid(self.ipc.request("get_property", "pid"))
            state = self.ipc.request("get_property", "mctl-render")
        except PlayerError as e:
            if str(e).startswith("mpv: ") and pid is not None:
                self._native_seen = (pid, False)
            return False
        n = state.get("shaders") if isinstance(state, dict) else None
        ok = isinstance(n, int) and not isinstance(n, bool) and n >= 2
        self._native_seen = (pid, ok)
        self._native_slots = (pid, n if ok else 0)
        return ok

    _native_slots = None            # (pid, slots a source that player process has)

    def native_chains(self):
        """True if the player runs a chain of effects on any source (D106 step b: mctl-render with 4 slots a source)."""
        if not self.native_shaders():
            return False
        known = self._native_slots
        return bool(known and known[0] == self._seen_pid and known[1] >= 4)

    def _native_slot(self, slot, path):
        """Slot `slot` of source 1 holds the program file `path` (None or an mpv shader: nothing). A refusal is not
        raised: it is written down for native_verdict, and the program that was there runs on (the engines then go
        back to it or to black, as with classic's refusals)."""
        want = path if path and is_program(path) else None
        pid, have = self._seen_pid, self._native_loaded[slot]
        if have is not None and have[1] != pid:
            have = self._native_loaded[slot] = None         # another player process: it holds nothing
        if (have[0] if have else None) == want:
            return
        if want is None:
            self.ipc.request("mctl-shader", "clear", 1, slot)
            self._native_loaded[slot] = None
            return
        if len(self._native_verdicts) > 32:
            self._native_verdicts.clear()
        try:
            self.ipc.request("mctl-shader", "load", 1, slot, want, wait=self.NATIVE_LOAD_WAIT)
        except PlayerError as e:
            message = str(e)
            message = message[5:] if message.startswith("mpv: ") else message
            if message.startswith("the GPU refused") or message == "invalid parameter":
                # the renderer's own refusal: the program that was there runs on, as the slot's record says
                self._native_verdicts[want] = ("refused", message)
            else:
                # no word (a slow build, no reply): the renderer may yet show it, or not. Nothing is said to be
                # refused, and the slot is held to be unknown, so the next push or value loads it again (the
                # review of #167: a value sent under the old program's names reached the new one)
                self._native_verdicts[want] = ("unknown", message)
                self._native_loaded[slot] = None
            return
        self._native_loaded[slot] = (want, pid)
        self._native_verdicts[want] = ("ok", "")

    def native_verdict(self, path):
        """("ok" | "refused", message) of mctl-render about the program file `path`, or None if it was never given one."""
        return self._native_verdicts.get(path)

    def native_values(self, slot, values, epoch=None, serial=None):
        """New values for the program in slot `slot` (0 the generator, 1 the effect), set while it plays: nothing is
        compiled. Only while `epoch` (the generator's) or `serial` (the effect's) is still current and that program
        is what the slot holds. True if it was done."""
        with self._lock:
            if slot == 0:
                self._check_source()
                if epoch != self.source_epoch or self._source is None:
                    return False
                path = self._source
            else:
                self._check_effect()
                if serial != self.effect_serial or self._effect is None:
                    return False
                path = self._effect
            have = self._native_loaded[slot]
            if not have or have[1] != self._seen_pid:
                # not known to be there (its load had no word, a slow build): the renderer says what the slot holds
                # now; if it is not that program, it is loaded again first
                try:
                    rows = self.ipc.request("get_property", "mctl-shaders")
                    there = next((r.get("path") for r in rows if isinstance(r, dict) and r.get("source") == 1 and r.get("slot") == slot), None)
                except (PlayerError, TypeError, AttributeError):
                    there = None
                if there == path:
                    self._native_loaded[slot] = (path, self._seen_pid)
                else:
                    self._native_slot(slot, path)
                have = self._native_loaded[slot]
            if not have or have[0] != path or have[1] != self._seen_pid:
                return False
            try:
                self.ipc.request("mctl-shader", "set", 1, slot, values)
            except PlayerError as e:
                # During a shader to clip fade the generator that still draws is the outgoing layer's, and slot 0 is the
                # front (clip) layer's, which has none: the renderer refuses ("invalid parameter"). Expected, not a failure:
                # the value is not set, and the shader is on its way out (D130, slice 1 review).
                if slot == 0 and str(e).endswith("invalid parameter"):
                    return False
                raise
            return True

    # --- the effect layer (mctl/effects.py) ------------------------------------
    @property
    def effect_shader(self):
        return self._effect

    def effect_on(self):
        """The effect's shader file if this mpv still has it, else None (a restarted mpv has lost it)."""
        with self._lock:
            self._check_effect()
            return self._effect

    def put_effect(self, shader, serial=None, epoch=None, clears=None):
        """Put the filter shader file `shader` on over whatever plays (a clip, a live input, a shader source), in
        place of the effect that is on. Returns the new effect serial, or None, with nothing changed, when `clears`
        is given and the screen was cleared since it was handed out (what a wish that waited for the worker
        carries: see `clears`), or when `serial` or `epoch` are given and an effect went on or off, or something
        was played or stopped, since they were handed out (the stricter rule, which the effects no longer use)."""
        with self._lock:
            self._check_source()
            self._check_effect()
            pid = self._note_pid(self.ipc.request("get_property", "pid"))      # before the look at `clears`: a new mpv moves it
            if clears is not None and clears != self.clears:
                return None
            if (serial is not None and serial != self.effect_serial) or (epoch is not None and epoch != self.source_epoch):
                return None
            previous = self._effect
            self._effect, self._effect_pid = shader, pid
            try:
                self._push_shaders()
                # the first text of an effect (a change of text leaves the buffers), and only where they are not
                # 8-bit already for a mapping or a shader source
                if self.effect_8bit and previous is None and not (self._mapping_mode or self._source):
                    self._apply_fbo()
            except PlayerError:
                self._effect = previous
                try:
                    self._push_shaders()
                except PlayerError:
                    pass
                raise
            self.effect_serial += 1
            self.effect_ended = ""
            return self.effect_serial

    def swap_effect(self, shader, serial):
        """Exchange the effect's file for another text of the same effect, only while `serial` is still current.
        True if it was done."""
        with self._lock:
            self._check_effect()
            if serial != self.effect_serial or self._effect is None:
                return False
            self._effect = shader
            self._push_shaders()
            return True

    def clear_effect(self, serial=None, why="off"):
        """Take the effect off; with `serial`, only that one. True if one was on and is now off. Without `serial`
        (somebody said Off) the effect serial moves on even when nothing is on: an effect that was asked for before
        the Off and has not reached the player yet must not arrive after it."""
        with self._lock:
            self._check_effect()
            if self._effect is None or (serial is not None and serial != self.effect_serial):
                if serial is None:
                    self.effect_serial += 1
                return False
            self._end_effect(why)
            return True

    def _end_source(self):
        """Something else takes the screen: the shader source comes off (a player that is down has lost it anyway)."""
        self.source_epoch += 1
        had, self._source, self._carrier = self._source, None, None
        if had is not None:
            try:
                self._push_shaders()
                self._apply_fbo()
            except PlayerError:
                pass

    def claim_screen(self):
        """Something else is about to be played but has not been loaded yet (a clip waiting for its dip to black):
        from now on a shader rotation no longer owns the screen. The source itself stays until the clip loads."""
        with self._lock:
            self.source_epoch += 1

    def source_opacity(self, value, epoch):
        """Set the opacity (0 to 255) only while `epoch` is still current; the check and the change are one step, so
        a rotation's own fade can never darken a clip that was started meanwhile. True if it was done."""
        with self._lock:
            if epoch != self.source_epoch:
                return False
            self.opacity(value)
            return True

    def opacity_now(self):
        """The opacity the picture has at this moment, 0 to 100 percent, or None if the player cannot say."""
        try:
            b = self.ipc.request("get_property", "brightness")
        except PlayerError:
            return None
        return max(0.0, min(100.0, 100.0 + b)) if isinstance(b, (int, float)) and not isinstance(b, bool) else None

    def clear_source(self, epoch):
        """Stop the carrier and its shader, only if `epoch` is still current and a carrier is what plays. True if done.
        The check and the stop are one step: a clip started in between is never stopped."""
        with self._lock:
            if epoch != self.source_epoch or (self._carrier is None and not self._standin_up()):
                return False
            self.clear("cleared")
            return True

    @property
    def source_shader(self):
        return self._source

    def play_source(self, shader, carrier, epoch=None, spawn=False):
        """Draw the generator shader file `shader` in place of the picture, over `carrier` (a blank picture from the
        player itself that gives the shader frames to draw on). With `epoch`, only if nothing else has been played
        since that epoch was handed out; otherwise None is returned and nothing changes. Returns the new epoch.
        If the carrier is already playing only the shader is exchanged, so the picture does not restart. An effect
        that is on stays on, after the source in the list: it filters what the source draws (D74)."""
        with self._lock:
            if epoch is not None and epoch != self.source_epoch:
                return None
            self._pipe, self._pipe_gone = False, None
            if not self.is_running():
                if not spawn:
                    raise PlayerError("player service is not running (systemctl start nxlx-player)")
                self._spawn(None, False)
            self._undo_pipe_globals()
            previous = self._source
            try:
                pid = self.ipc.request("get_property", "pid")
                # The carrier is left alone only if this side loaded it last, into this mpv, and mpv says it plays.
                # mpv's `path` alone is not enough: it lags a load (a live input's pipe is loaded without waiting
                # for it, so `path` could still name the carrier of the generator before, and the pipe then stayed
                # on screen with its helper stopped). The record alone is not enough either: a carrier mpv has
                # dropped must be loaded again. When the two disagree it is loaded, which costs a restart of a
                # blank picture and nothing else.
                mine = self._carrier == carrier and self._source_pid == pid
                native = is_program(shader) and self.fades_native()
                self._source, self._source_pid = shader, pid
                self._push_shaders()
                self._apply_fbo()
                if native:
                    # The New renderer (D130): the program is the front layer's picture and no blank clip is loaded under it.
                    # A clip that was there is stopped once the program is in (a program the GPU refused leaves it: the caller
                    # then puts black or the shader before in its place, as for a carrier). A cut.
                    verdict = self._native_verdicts.get(shader)
                    if (previous is None or not is_program(previous) or self._carrier is not None) and not (verdict and verdict[0] == "refused"):
                        try:
                            self.ipc.request("stop")
                        except PlayerError:
                            pass
                    self._standin = carrier
                    self._carrier = None
                    # a start is never paused (D175): the front layer may hold the pause of what was there before
                    self.ipc.request("set_property", "pause", False)
                else:
                    try:
                        current = self.ipc.request("get_property", "path")
                    except PlayerError:
                        current = None
                    if not mine or current != carrier:
                        self.ipc.request("loadfile", carrier, "replace")
                        self._wait_for_path(carrier)
                        if self.ipc.request("get_property", "path") != carrier:
                            raise PlayerError("the player did not start the blank picture the shader is drawn on")
                        self.ipc.request("set_property", "keep-open", "no")     # only once the carrier is what plays
                    self._carrier = carrier
                    self.ipc.request("set_property", "pause", False)
                    self.ipc.request("set_property", "loop-file", "no")
                    self.ipc.request("set_property", "loop-playlist", "no")
            except PlayerError:
                self._source = previous if previous != shader else None
                if self._source is None:
                    self._carrier = None
                try:
                    self._push_shaders()
                    self._apply_fbo()
                except PlayerError:
                    pass
                raise
            self.source_epoch += 1
            return self.source_epoch

    def swap_source(self, shader, epoch):
        """Exchange the shader source for another file, or None for the bare carrier (black), only while `epoch` is
        still current. True if it was done. The buffers' format is set only when a source comes or goes (the bare
        carrier, a player that was restarted), never for another text of a source that stays: setting it makes mpv
        set its renderer up anew, and a generator's text is exchanged at every change of a value."""
        with self._lock:
            if epoch != self.source_epoch:
                return False
            had, self._source = self._source, shader
            self._push_shaders()
            if (had is None) != (self._source is None):
                self._apply_fbo()
            return True

    def flip(self, horizontal, on):
        """Mirror the picture left-right or upside down (a video filter; about half a core more on a Pi 4 at 1080p)."""
        label = "@mctlfliph" if horizontal else "@mctlflipv"
        try:
            self.ipc.request("vf", "remove", label)
        except PlayerError:
            pass
        if on:
            self.ipc.request("vf", "add", "%s:%s" % (label, "hflip" if horizontal else "vflip"))

    def volume_step(self, delta):
        self.ipc.request("add", "volume", float(delta))

    def opacity(self, value):
        """0..255 like the old panel. mpv cannot blend against other layers, so
        this fades to black (correct for a black stage background)."""
        value = min(255, max(0, int(value)))
        self._set("brightness", int(round(-100 * (1 - value / 255.0))))

    def size(self, percent):
        """Scale the picture around the centre; 100 is fit-to-window."""
        self._set("video-zoom", math.log2(max(1, min(400, float(percent))) / 100.0))

    def position(self, x, y=0):
        """Shift the picture; units are thousandths of the picture width and height (y positive moves it down)."""
        self._set("video-pan-x", max(-3000, min(3000, float(x))) / 1000.0)
        self._set("video-pan-y", max(-3000, min(3000, float(y))) / 1000.0)

    def loop(self, enabled):
        """Loop the current clip (or the whole playlist when there are several). A clip that plays through a list goes
        on to the end of this pass and ends there as a plain clip would: loop-file does not end a list, so `end` does
        (the renderer sets it for this file alone), and Loop on again clears it. Loop on over a plain clip leaves it
        plain until its next load: nothing is reloaded in the middle of playing (D118)."""
        view = self._front_list()
        if view is not None:
            if enabled:
                self._set("end", "none")
                self._set("loop-file", "inf")
            else:
                try:
                    at = self.ipc.direct("get_property", "time-pos")
                except PlayerError:
                    at = 0.0                            # still opening: the first pass
                micro = round(view.length * 1e6)        # as the demuxer adds the lengths up, with a hair to spare for the join's frame
                self._set("end", "%.6f" % ((view.pass_of(at) + 1) * micro / 1e6 - 0.001))
                self._set("loop-file", "no")
            return
        count = self.ipc.request("get_property", "playlist-count") or 0
        self._set("loop-file", "inf" if (enabled and count <= 1) else "no")
        self._set("loop-playlist", "inf" if (enabled and count > 1) else "no")

    def mute(self, muted):
        self._set("mute", bool(muted))

    def rotate(self, degrees):
        if degrees not in (0, 90, 180, 270):
            raise PlayerError("rotation must be 0, 90, 180 or 270")
        self._set("video-rotate", int(degrees))

    TEST_PATTERN = "av://lavfi:smptehdbars=size=1920x1080:rate=25"
    # 5 s of 440 Hz, on the left, the right or both channels (the old Settings tab's test tones)
    TEST_TONES = {"left": "av://lavfi:aevalsrc=0.5*sin(440*2*PI*t)|0:s=48000:d=5",
                  "right": "av://lavfi:aevalsrc=0|0.5*sin(440*2*PI*t):s=48000:d=5",
                  "both": "av://lavfi:aevalsrc=0.5*sin(440*2*PI*t)|0.5*sin(440*2*PI*t):s=48000:d=5"}

    def status(self):
        if not self.is_running():
            return {"running": False}
        out = {"running": True}
        with_path = self._standin_up()
        for key, prop in (("path", "path"), ("position", "time-pos"), ("duration", "duration"),
                          ("paused", "pause"), ("speed", "speed"), ("volume", "volume"), ("muted", "mute"), ("loop_file", "loop-file"), ("loop_playlist", "loop-playlist"),
                          ("playlist_pos", "playlist-pos"), ("playlist_count", "playlist-count")):
            try:
                out[key] = self.ipc.request("get_property", prop)
            except PlayerError:
                out[key] = None
        if with_path and out.get("path") is None and self._standin_up():
            out["path"] = self._standin         # a program that is the picture, in a layer with no clip: see path_now
        return out

    def playlist_files(self, limit=500):
        """The files of the list mpv holds now, in its order (what the render bridge goes back to, D94). Read only."""
        try:
            items = self.ipc.request("get_property", "playlist")
        except PlayerError:
            return []
        if not isinstance(items, list):
            return []
        return [i["filename"] for i in items[:limit] if isinstance(i, dict) and isinstance(i.get("filename"), str)]


PROGRAM_HEAD = b"//!MCTL 1\n"


def is_program(path):
    """Whether `path` is one of the New renderer's program files (D106; mctl/shaders.py writes them), not an mpv shader."""
    try:
        with open(path, "rb") as f:
            return f.read(len(PROGRAM_HEAD)) == PROGRAM_HEAD
    except (OSError, TypeError):
        return False


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:
        with open("/proc/%d/stat" % pid) as f:
            return f.read().split(") ", 1)[1][0] != "Z"
    except (OSError, IndexError):
        return True
