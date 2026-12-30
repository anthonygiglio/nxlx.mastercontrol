# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""A screen that comes after the player has started (D95, D90).

The order at a show is the Pi boots, then the projector warms up. mctl-render cannot start without a screen
(`render/src/out.c`: "no screen is connected", exit 2), so the player's service falls back to classic mpv, and classic
mpv takes a screen when one comes. Nothing then brought the box back to mctl-render, though the owner chose it.

When the fallback was only for want of a screen, the player starts a small watcher before it becomes mpv. The watcher
reads the connector status files under /sys/class/drm (any connector on any card, none hard-coded: the same
`hardware.drm_connectors` that screenmode reads) once a second. When a screen has stayed connected for SETTLE_SECONDS,
it ends the player's process, and systemd (`Restart=always`) starts the service again by its normal path: the screen's
mode is chosen as at any start and mctl-render is tried, with the same gate as ever (a mctl-render that fails to start
or ends twice stays on classic). It is not a restart loop: after a switch the next one waits WAITS in turn (30 s, 60 s,
120 s, then 300 s). There is no total: a no-screen fallback never leaves the box on classic for the rest of the boot, it only
makes it wait longer. The wait starts again at 30 s once the last switch is more than RESET_SECONDS old, i.e. mctl-render
has drawn that long since. The first switch of a boot has no wait.

The switch times are kept in STATE in the player's state folder (`paths.player_state_dir`, a StateDirectory= of the
unit: owned by the account that runs the player, kept across any restart of the service and of the box), keyed by the
boot's id. The watcher tries to write the file when it starts; if it cannot, it logs that once and keeps a floor of
GAP_SECONDS after its own start for every switch, so that a count that cannot be kept never allows a quick loop.
A crash fallback is never watched: the screen is not what failed there.

A node that draws with classic mpv by choice (or because its board cannot run mctl-render) is watched too when its player
starts with no screen: mpv may open a screen that comes later, but with that screen's own mode and not the one chosen for it
(D90), a clip that was started before has lost its video, and the player's report goes on saying that no screen is
connected. The same watcher ends the player once, with the same waits, and the next start is a normal one. Only a start
with no screen is watched: a screen that goes away later is left to mpv, as before.

The restart empties the player, as any restart does: the automatic start runs again if one is set, and else nothing plays
until somebody presses Play. That includes the sound: on a node used for sound only, connecting a screen cuts what is heard,
and only the automatic start brings sound back by itself.
"""
import functools
import os
import signal
import sys
import time

from . import hardware, paths, screenmode

UNIT = "nxlx-player.service"    # the only service whose process a watcher may end
STATE = "late-screen.json"      # in the player's state folder: {"boot": id, "switches": [monotonic seconds, ...]}
POLL_SECONDS = 1.0
SETTLE_SECONDS = 3.0            # a screen must stay connected this long (its modes are read after the kernel has them)
GAP_SECONDS = 30.0              # the floor of a watcher that cannot keep a count
WAITS = (30.0, 60.0, 120.0, 300.0)      # the wait after the 1st, 2nd, 3rd and later switch of a run of switches
RESET_SECONDS = 600.0           # a switch this old (mctl-render has drawn since) no longer counts: the waits start again
KEEP = 8                        # switches kept in the file

# renderer.Supervisor.run's words for the two ends that exit 2 gives: mctl-render ends with 2 when it has no screen with a
# mode (render/src/out.c), before it answers ("did not start") or after it has drawn, when the screen went away and
# presenting failed ("ended twice in a row"). Any other exit code is a crash, and stays on classic.
NO_SCREEN_WHY = ("mctl-render did not start (exit 2)", "mctl-render ended twice in a row (exit 2)")


def connected_screens(sysfs):
    """The names of the screens mctl-render could draw on in hardware.drm_connectors()' list: status connected AND at
    least one mode (a projector says "connected" before its EDID is read, and mctl-render takes only a connector with
    modes: out.c, pick_connector). A writeback connector is not a screen."""
    return sorted(c["connector"] for c in sysfs
                  if c.get("status") == "connected" and c.get("modes") and not str(c.get("connector", "")).lower().startswith("writeback"))


def no_screen_fallback(why, sysfs):
    """True when mctl-render ended with exit 2 (NO_SCREEN_WHY) AND no screen with a mode is connected now: the one kind of
    fallback that a screen can undo. A board whose /sys lists no connector at all cannot say; any other end is a crash."""
    return bool(sysfs) and why in NO_SCREEN_WHY and not connected_screens(sysfs)


def classic_without_screen(extra_args, sysfs):
    """True when classic mpv, drawing through DRM itself, is about to start with no screen that has a mode. A board whose
    /sys lists no connector at all cannot say."""
    return "--gpu-context=drm" in extra_args and bool(sysfs) and not connected_screens(sysfs)


def start_time(pid):
    """Field 22 of /proc/PID/stat (clock ticks after boot), which tells one process of a pid from the next one, or None."""
    try:
        with open("/proc/%d/stat" % pid) as f:
            return f.read().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        return None


class Watcher:
    """`step()` once a second until it says the time has come. The clock, the sysfs reading, the file and the way the
    player is ended are all handed in, so a test runs it on a fake /sys tree and a fake clock."""

    def __init__(self, rundir, log, sysfs, clock=time.monotonic, sleep=time.sleep,
                 boot=None, end_player=None, alive=None, settle=SETTLE_SECONDS, gap=GAP_SECONDS, waits=WAITS, reset=RESET_SECONDS,
                 classic=False):
        self.classic = classic      # classic mpv is what draws after the switch too: only the words differ
        self.path = os.path.join(rundir, STATE)
        self.log, self.sysfs, self.clock, self.sleep = log, sysfs, clock, sleep
        self.boot = screenmode.boot_id() if boot is None else boot
        self.end_player = end_player or (lambda: None)
        self.alive = alive or (lambda: True)
        self.settle, self.gap, self.waits, self.reset = settle, gap, waits, reset
        self.began = clock()
        self.floor = False          # the count cannot be written: every switch waits GAP_SECONDS after this watcher began
        self._probe()
        self.since = None           # when the screens now connected were first seen so
        self.spent = False

    def _probe(self):
        """Write the file as it is (or empty) now, to know that it can be kept; if not, say so once and use the floor."""
        try:
            screenmode.write_json(self.path, {"boot": self.boot, "switches": self._switches()})
        except OSError as e:
            self.floor = True
            self.log("nxlx-player: %s: the count of switches cannot be kept (%s); no switch comes sooner than %d s "
                     "after the player starts, whatever the count says"
                     % ("screen output" if self.classic else "renderer", e.strerror or e, self.gap))

    def _switches(self):
        data = screenmode.read_json(self.path)
        if data.get("boot") != self.boot or not isinstance(data.get("switches"), list):
            return []
        return [t for t in data["switches"] if isinstance(t, (int, float)) and not isinstance(t, bool)]

    def step(self):
        """True once, when the player should be ended for a screen that has come; False before, and for ever after."""
        if self.spent:
            return False
        try:
            names = connected_screens(self.sysfs())
        except Exception:
            names = []
        now = self.clock()
        if not names:
            self.since = None       # a screen that goes again starts the wait over
            return False
        if self.since is None:
            self.since = now
        if now - self.since < self.settle:
            return False
        if self.floor and now - self.began < self.gap:
            return False            # the count cannot be kept (so a file read here may be stale): never sooner than the floor
        switches = self._switches()
        run = 0                     # how many switches in a row, each less than `reset` after the one before (or before now)
        edge = now
        for t in reversed(switches):
            if edge - t >= self.reset:
                break
            run, edge = run + 1, t
        if run:
            wait = self.waits[min(run, len(self.waits)) - 1]
            if now - switches[-1] < wait:
                return False        # the screen may be flapping: wait out the wait, then look again
        switches = switches[-KEEP:]
        wait_next = self.waits[min(run + 1, len(self.waits)) - 1]
        self.spent = True
        switches.append(now)
        try:
            screenmode.write_json(self.path, {"boot": self.boot, "switches": switches})
        except OSError:
            pass                    # said at the start if the file cannot be written; the next watcher then has the floor
        if self.classic:
            self.log("nxlx-player: screen output: a screen is connected now (%s) and the player started without one; "
                     "restarting the player once so that it draws there in the mode chosen (the next restart waits at least %d s)"
                     % (", ".join(names), wait_next))
        else:
            self.log("nxlx-player: renderer: a screen is connected now (%s) and mctl-render did not start only because there "
                     "was none; restarting the player once so that mctl-render draws (the next switch waits at least %d s)"
                     % (", ".join(names), wait_next))
        self.end_player()
        return True

    def watch(self):
        while self.alive():
            if self.step():
                return True
            self.sleep(POLL_SECONDS)
        return False


def still_running(pid, began):
    """True while `pid` is the process whose start time was `began` (not gone, and not a pid reused by another)."""
    return start_time(pid) == began


def end_process(pid, began):
    """SIGTERM to `pid` only if it is still the process that began at `began`; True when it was sent."""
    if not still_running(pid, began):
        return False
    os.kill(pid, signal.SIGTERM)        # mpv quits; Restart=always starts the service again
    return True


def not_the_service(pid, env, cgroup):
    """None only when `pid`, whose /proc/PID/cgroup says `cgroup`, is the main process of nxlx-player.service; else the
    check that failed, in words for the log. INVOCATION_ID alone does not say so: every child of any service inherits it
    (a CI runner's tests, for one). SYSTEMD_EXEC_PID names the process systemd started, on systemd 248 and later."""
    if not env.get("INVOCATION_ID"):
        return "INVOCATION_ID is not set"
    if env.get("SYSTEMD_EXEC_PID", str(pid)) != str(pid):
        return "SYSTEMD_EXEC_PID is %s and this process is %d" % (env["SYSTEMD_EXEC_PID"], pid)
    if not any(line.rstrip().endswith("/" + UNIT) for line in cgroup.splitlines()):
        return "its cgroup is not that of " + UNIT
    return None


def service_process(pid, env, cgroup):
    """True only when `pid` is the main process of nxlx-player.service (not_the_service)."""
    return not_the_service(pid, env, cgroup) is None


def why_no_watch(root="/", env=None):
    """Why for_service() gives no watch to this process, in words for the log, or None when it gives one."""
    pid = os.getpid()
    try:
        with open(os.path.join(root, "proc/%d/cgroup" % pid)) as f:
            cgroup = f.read()
    except OSError as e:
        return "its cgroup cannot be read (%s)" % (e.strerror or e)
    return not_the_service(pid, os.environ if env is None else env, cgroup)


def for_service(root="/", env=None):
    """What `nxlx-player serve` hands to Player.serve as `watch_screen`: start() for this very process and the connectors
    under `root`, when this process is the player's own service; None for any other (a player run by hand, a test)."""
    if why_no_watch(root, env) is not None:
        return None
    return functools.partial(start, paths.player_state_dir(), pid=os.getpid(), sysfs=functools.partial(hardware.drm_connectors, root))


def say_off(why, log, classic=False):
    """What Player.serve calls in place of start() when for_service() gave no watch: one line, and nothing is started."""
    log("nxlx-player: %s: no screen with a mode is connected, and the watch for one is off: this process is not the main "
        "process of %s (%s)" % ("screen output" if classic else "renderer", UNIT, why))


def start(rundir, log, pid, sysfs, boot=None, classic=False):
    """Called by the player just before it becomes mpv, after a fallback that a screen can undo (no_screen_fallback), or
    with `classic` when classic mpv is what this node draws with and no screen is there (classic_without_screen). `pid` is
    the process the watcher may end and `sysfs` reads the connectors: neither has a default, and only for_service gives
    them, so nothing but the service itself can be ended.
    Starts the watcher in a detached grandchild (as detach_socket_opener does: no zombie, and the exec of mpv leaves
    it running). Never raises. Returns True when a watcher was started."""
    try:
        began = start_time(pid)
        if began is None:
            return False
        if classic:
            log("nxlx-player: screen output: no screen with a mode is connected; watching for one, to restart the player when it comes")
        else:
            log("nxlx-player: renderer: no screen with a mode is connected; watching for one, to start mctl-render when it comes")
        child = os.fork()
    except Exception:
        return False
    if child == 0:
        try:
            if os.fork() == 0:
                os.setsid()
                Watcher(rundir, log, sysfs, boot=boot, classic=classic, end_player=lambda: end_process(pid, began),
                        alive=lambda: still_running(pid, began)).watch()
                os._exit(0)
        except BaseException:
            pass
        finally:
            os._exit(0)
    os.waitpid(child, 0)
    return True
