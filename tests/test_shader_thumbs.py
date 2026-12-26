# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The pictures of shaders (D181, mctl/thumbs.py) and GET /api/shaders/thumb.

Most tests give the cache a stand-in for the headless mctl-render that writes a small JPEG, so they judge the queue it
shares with the clips, the keys, the failures and the routes. RealRenderTest draws real pictures with the real
mctl-render (make -C render) on Mesa's software GPU, beside a second mctl-render that stands for the node's output, and
measures that output's frames while the pictures are made."""
import json
import os
import shutil
import tempfile
import threading
import time
import unittest

from mctl import shaders as S, thumbs as thumbs_mod
from mctl.thumbs import Thumbs
from tests.test_server import ServerBase
from tests.test_thumbs import FakeMpv, fake_jpeg, until

BRIGHT = "/*{}*/\nvoid main() { gl_FragColor = vec4(1.0, 0.8, 0.2, 1.0); }\n"
CLOCK = "/*{}*/\nvoid main() { gl_FragColor = vec4(TIME / 10.0, 0.0, 0.0, 1.0); }\n"
INPUTS = ("/*{\"INPUTS\": [{\"NAME\": \"level\", \"TYPE\": \"float\", \"DEFAULT\": 0.5}]}*/\n"
          "void main() { gl_FragColor = vec4(level, level, level, 1.0); }\n")
BROKEN = "/*{}*/\nvoid main() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0) }\n"     # no semicolon: the GPU refuses it


def setUpModule():
    # the wait for a quiet screen (D181) off for the tests of other things; GateTest sets its own
    global _IDLE
    _IDLE = thumbs_mod.SHADER_IDLE_SECONDS
    thumbs_mod.SHADER_IDLE_SECONDS = 0.0


def tearDownModule():
    thumbs_mod.SHADER_IDLE_SECONDS = _IDLE


def read(path):
    with open(path, "rb") as f:
        return f.read()


def disk_key(path):
    return thumbs_mod.shader_key(read(path))


class FakeRender:
    """Stands in for the headless mctl-render: writes `out` (or nothing) and answers `ok` ("ok", "failed",
    ("failed", words), "timeout", "error", ...), or raises `raises`. Keeps each program file's text."""

    def __init__(self):
        self.calls = []
        self.programs = []
        self.ok = "ok"
        self.out = fake_jpeg()
        self.raises = None
        self.gate = None
        self.lock = threading.Lock()
        self.running = 0
        self.most = 0

    def __call__(self, program, out, timeout):
        with self.lock:
            self.calls.append(program)
            with open(program, encoding="utf-8") as f:
                self.programs.append(f.read())
            self.running += 1
            self.most = max(self.most, self.running)
        try:
            if self.gate is not None:
                self.gate.wait(10)
            if self.raises is not None:
                raise self.raises
            if self.out is not None:
                with open(out, "wb") as f:
                    f.write(self.out)
            return self.ok
        finally:
            with self.lock:
                self.running -= 1


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.dir = os.path.join(self.tmp, "shaders")
        os.makedirs(self.dir)
        self.folder = os.path.join(self.tmp, "state", "thumbs")
        self.mpv = FakeMpv()
        self.render = FakeRender()
        self.busy = False
        self.log = []
        self.t = self.make()

    def make(self, **kw):
        kw.setdefault("quiet", 0.2)
        kw.setdefault("busy", lambda: self.busy)
        kw.setdefault("log", self.log.append)
        kw.setdefault("render", self.render)
        t = Thumbs(self.folder, run=self.mpv, rest=0, **kw)
        self.addCleanup(t.stop)
        return t

    def shader(self, name, text=BRIGHT):
        path = os.path.join(self.dir, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return os.path.realpath(path)

    def settle(self, t, path):
        t.token(path)
        self.assertTrue(until(t.idle), "the worker should finish")
        return t.token(path)


class ShaderCacheTest(Base):
    def test_a_shader_gets_a_picture_drawn_at_three_seconds_with_its_defaults(self):
        path = self.shader("glow.fs", INPUTS)
        self.assertIsNone(self.t.token(path))           # asked for, never waited for
        key = self.settle(self.t, path)
        self.assertEqual(key, disk_key(path))
        self.assertEqual(self.t.read(path), (fake_jpeg(), key))
        program = self.render.programs[0].split("\n")
        self.assertEqual(program[:3], ["//!MCTL 1", "//!KIND generator", "//!SIZE 320 180"])
        self.assertIn("//!INPUT float level 0.5", program)
        self.assertIn("//!CONTROL speed 0.0", program)       # TIME held still ...
        self.assertIn("//!CONTROL offset 3.0", program)      # ... at 3 s
        self.assertEqual(self.mpv.calls, [])                  # mpv is not asked for a shader

    def test_the_key_is_the_bytes_so_an_edit_gets_a_new_picture_and_the_old_one_goes(self):
        path = self.shader("a.fs")
        old = self.settle(self.t, path)
        self.assertTrue(os.path.isfile(os.path.join(self.folder, old + ".jpg")))
        time.sleep(0.01)
        self.shader("a.fs", CLOCK)                         # a corrected or replaced upload
        self.assertIsNone(self.t.token(path))
        self.assertFalse(os.path.exists(os.path.join(self.folder, old + ".jpg")))
        new = self.settle(self.t, path)
        self.assertNotEqual(new, old)
        self.assertEqual(len(self.render.calls), 2)

    def test_the_same_bytes_elsewhere_share_the_picture(self):
        a, b = self.shader("a.fs"), self.shader("b.fs")
        key = self.settle(self.t, a)
        self.assertEqual(self.t.token(b), key)
        self.assertEqual(len(self.render.calls), 1)

    def test_kept_across_a_restart_and_the_file_is_read_once(self):
        path = self.shader("a.fs")
        key = self.settle(self.t, path)
        self.t.stop()
        t = self.make()
        self.assertEqual(t.token(path), key)
        reads = []
        real = thumbs_mod.read_shader
        self.addCleanup(setattr, thumbs_mod, "read_shader", real)
        thumbs_mod.read_shader = lambda p: reads.append(p) or real(p)
        for _ in range(5):
            self.assertEqual(t.token(path), key)
        self.assertEqual(reads, [])                         # its size and times did not change: not read again

    def test_one_job_at_a_time_across_clips_and_shaders_in_order(self):
        media = os.path.join(self.tmp, "video")
        os.makedirs(media)
        clip = os.path.join(media, "c.mp4")
        with open(clip, "wb") as f:
            f.write(b"clip")
        order = []
        self.mpv.before = lambda p: order.append(os.path.basename(p))
        real_render = self.render

        def render(program, out, timeout):
            order.append("shader")
            self.assertIsNone(self.t._child)                # no mpv runs beside it
            return real_render(program, out, timeout)
        self.t._render_fn = render
        s = self.shader("s.fs")
        self.t.token(os.path.realpath(clip))
        self.t.token(s)
        self.assertTrue(until(self.t.idle))
        self.assertEqual(order, ["c.mp4", "shader"])
        self.assertEqual(self.render.most, 1)

    def test_nothing_is_made_while_a_transition_runs_and_a_stopped_job_is_done_again(self):
        path = self.shader("a.fs")
        self.busy = True
        self.t.token(path)
        time.sleep(0.6)
        self.assertEqual(self.render.calls, [])
        self.busy = False
        self.render.ok = "again"                            # a transition began while it drew
        self.assertTrue(until(lambda: len(self.render.calls) >= 1))
        self.render.ok = "ok"
        self.assertTrue(until(lambda: self.t.token(path) is not None))
        self.assertGreaterEqual(len(self.render.calls), 2)
        self.assertEqual(self.t._failed, {})

    def test_a_shader_the_gpu_refuses_is_kept_as_failed_until_its_bytes_change(self):
        path = self.shader("bad.fs", BROKEN)
        self.render.ok = ("failed", "the GPU refused the shader: 0:3(55): error: syntax error, unexpected '}'")
        self.assertIsNone(self.settle(self.t, path))
        key = disk_key(path)
        self.assertIn(key, self.t._failed)
        self.assertTrue(any("bad.fs" in l and "GPU refused it" in l and "syntax error" in l for l in self.log), self.log)
        self.t.stop()
        t = self.make()
        self.assertIsNone(t.token(path))
        self.assertTrue(until(t.idle))
        self.assertEqual(len(self.render.calls), 1)          # not tried again after a restart
        self.render.ok = "ok"
        self.shader("bad.fs", BRIGHT)                         # corrected
        self.assertIsNotNone(self.settle(t, path))

    def test_a_new_shader_version_tries_every_failure_again(self):
        path = self.shader("bad.fs", BROKEN)
        self.render.ok = ("failed", "the GPU refused the shader: 0:1: error")
        self.assertIsNone(self.settle(self.t, path))
        self.t.stop()
        self.addCleanup(setattr, thumbs_mod, "SHADER_VERSION", thumbs_mod.SHADER_VERSION)
        thumbs_mod.SHADER_VERSION += 1
        self.render.ok = "ok"
        t = self.make()
        self.assertIsNotNone(self.settle(t, path))

    def test_a_file_the_node_cannot_read_as_a_shader_is_failed_and_never_drawn(self):
        path = self.shader("junk.fs", "this is not ISF")
        self.assertIsNone(self.settle(self.t, path))
        self.assertEqual(self.render.calls, [])
        self.assertIn(disk_key(path), self.t._failed)
        self.assertTrue(any("junk.fs" in l and "cannot read it" in l for l in self.log), self.log)

    def test_passing_failures_are_tried_later_and_not_kept(self):
        for answer in ("timeout", "error", ("failed", "the renderer did not build the program in time"),
                       ("failed", "invalid parameter"), "failed"):
            path = self.shader("p-%d.fs" % len(self.render.calls), BRIGHT + "// %r\n" % (answer,))
            self.render.ok = answer
            self.assertIsNone(self.settle(self.t, path))
            self.assertEqual(self.t._failed, {})
            self.assertIn(disk_key(path), self.t._retry)

    def test_a_build_out_of_time_is_tried_again_and_then_made(self):
        path = self.shader("slow.fs")
        self.render.ok = ("failed", "the renderer did not build the program in time")
        self.assertIsNone(self.settle(self.t, path))
        key = disk_key(path)
        self.assertNotIn(key, self.t._failed)
        self.assertIn(key, self.t._retry)
        self.render.ok = "ok"
        self.t._retry[key][1] = 0.0                             # its wait is over
        self.assertIsNotNone(self.settle(self.t, path))

    def test_one_shader_that_cannot_be_drawn_does_not_switch_the_others_off(self):
        made = self.shader("made.fs", CLOCK)
        made_key = self.settle(self.t, made)
        bad = self.shader("bad.fs", BRIGHT + "// bad\n")
        key = disk_key(bad)
        self.render.ok = "error"
        for n in range(thumbs_mod.TRIES):
            self.settle(self.t, bad)
            if key in self.t._retry:
                self.t._retry[key][1] = 0.0
        self.assertIn(key, self.t._failed, "the one file, after its tries")
        self.assertTrue(self.t._making_shaders, "the others are still made")
        self.render.ok = "ok"
        self.assertIsNotNone(self.settle(self.t, self.shader("good.fs", INPUTS)))
        self.assertEqual(self.t.token(made), made_key)

    def test_a_renderer_that_cannot_draw_here_is_given_up_for_this_run_and_said_once(self):
        earlier = self.shader("earlier.fs", CLOCK)
        earlier_key = self.settle(self.t, earlier)
        self.render.ok = "error"
        for i in range(thumbs_mod.RENDER_FAULTS):
            self.settle(self.t, self.shader("e%d.fs" % i, BRIGHT + "// %d\n" % i))
        self.assertFalse(self.t._making_shaders)
        self.assertTrue(self.t.shaders)
        self.assertEqual(self.t.token(earlier), earlier_key, "a picture made already is still served")
        self.assertEqual(sum("could not draw" in l for l in self.log), 1, self.log)
        n = len(self.render.calls)
        self.assertIsNone(self.t.token(self.shader("later.fs", INPUTS)))
        self.assertTrue(until(self.t.idle))
        self.assertEqual(len(self.render.calls), n)
        self.assertEqual(self.t._failed, {})

    def test_forget_removes_it_at_once(self):
        path = self.shader("a.fs")
        key = self.settle(self.t, path)
        self.t.forget(path)
        self.assertFalse(os.path.exists(os.path.join(self.folder, key + ".jpg")))

    def test_what_mctl_render_wrote_is_checked(self):
        for out in (None, b"not a jpeg", fake_jpeg(1920, 1080)):
            self.render.out = out
            path = self.shader("w%d.fs" % len(self.render.calls), BRIGHT + "// %d\n" % len(self.render.calls))
            self.assertIsNone(self.settle(self.t, path))
            self.assertIn(disk_key(path), self.t._failed)

    def test_a_link_and_a_large_file_are_not_read(self):
        target = self.shader("real.fs")
        link = os.path.join(self.dir, "link.fs")
        os.symlink(target, link)
        with self.assertRaises(OSError):
            thumbs_mod.read_shader(link)
        big = self.shader("big.fs", BRIGHT + "//" + "x" * thumbs_mod.SHADER_MAX_BYTES + "\n")
        self.assertIsNone(self.t.token(big))
        self.assertTrue(until(self.t.idle))
        self.assertEqual(self.render.calls, [])

    def test_no_renderer_no_shader_pictures_and_clips_go_on(self):
        t = Thumbs(os.path.join(self.tmp, "other"), run=self.mpv, rest=0, quiet=0.2, render_bin=os.path.join(self.tmp, "nothere"))
        self.addCleanup(t.stop)
        self.assertFalse(t.shaders)
        self.assertIsNone(t.token(self.shader("a.fs")))
        self.assertTrue(t.idle())
        media = os.path.join(self.tmp, "m.mp4")
        with open(media, "wb") as f:
            f.write(b"clip")
        self.assertIsNotNone(self.settle(t, media))

    def test_off_where_clip_thumbnails_are_off_with_the_same_opt_in(self):
        for board in ("pi3", "pi-other", "arm-other"):
            self.assertFalse(thumbs_mod.made_here(board, {}))
            t = Thumbs(os.path.join(self.tmp, board), enabled=thumbs_mod.made_here(board, {}), render=self.render)
            self.assertFalse(t.shaders)
            self.assertIsNone(t.token(self.shader("a.fs")))
            on = Thumbs(os.path.join(self.tmp, board + "-on"), enabled=thumbs_mod.made_here(board, {"NXLX_THUMBNAILS": "on"}),
                        render=self.render)
            self.addCleanup(on.stop)
            self.assertTrue(on.shaders)
        t = Thumbs(os.path.join(self.tmp, "pi4-off"), enabled=thumbs_mod.made_here("pi4", {"NXLX_THUMBNAILS": "off"}), render=self.render)
        self.assertFalse(t.shaders)
        self.assertTrue(thumbs_mod.made_here("pi4", {}))
        self.assertEqual(self.render.calls, [])

    def test_the_queue_survives_an_interruption(self):
        """A job running when the panel stops is not counted: the index keeps no failure, and the next run asks
        for it again at the next listing."""
        path = self.shader("a.fs")
        self.render.gate = threading.Event()
        self.t.token(path)
        self.assertTrue(until(lambda: self.render.calls))
        self.render.ok = "stopped"
        threading.Timer(0.2, self.render.gate.set).start()
        self.t.stop()
        index = os.path.join(self.folder, thumbs_mod.INDEX)
        if os.path.exists(index):
            with open(index) as f:
                self.assertEqual(json.load(f)["failed"], {})
        self.render.gate, self.render.ok = None, "ok"
        self.assertIsNotNone(self.settle(self.make(), path))


class RunnerTest(Base):
    """The runner itself, with a script in mctl-render's place."""

    def script(self, body):
        path = os.path.join(self.tmp, "fake-render")
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + body)
        os.chmod(path, 0o755)
        return path

    def test_one_that_never_answers_is_killed_at_the_deadline_and_none_is_left(self):
        t = Thumbs(os.path.join(self.tmp, "r"), rest=0, render_bin=self.script("exec sleep 60\n"))
        self.addCleanup(t.stop)
        work = tempfile.mkdtemp(dir=self.tmp)
        self.addCleanup(shutil.rmtree, work, True)
        started = time.monotonic()
        self.assertEqual(t._run_render(os.path.join(work, "p.prog"), os.path.join(work, "o.jpg"), 1.0), "timeout")
        self.assertLess(time.monotonic() - started, 4.0)
        self.assertIsNone(t._child)

    def test_one_that_ends_at_once_is_an_error_not_a_failure(self):
        t = Thumbs(os.path.join(self.tmp, "r"), rest=0, render_bin=self.script("exit 3\n"))
        self.addCleanup(t.stop)
        work = tempfile.mkdtemp(dir=self.tmp)
        self.addCleanup(shutil.rmtree, work, True)
        self.assertEqual(t._run_render(os.path.join(work, "p.prog"), os.path.join(work, "o.jpg"), 5.0), "error")

    def test_a_transition_stops_it(self):
        busy = []
        t = Thumbs(os.path.join(self.tmp, "r"), rest=0, render_bin=self.script("exec sleep 60\n"), busy=lambda: bool(busy))
        self.addCleanup(t.stop)
        work = tempfile.mkdtemp(dir=self.tmp)
        self.addCleanup(shutil.rmtree, work, True)
        threading.Timer(0.3, busy.append, (1,)).start()
        self.assertEqual(t._run_render(os.path.join(work, "p.prog"), os.path.join(work, "o.jpg"), 10.0), "again")

    def test_it_runs_at_the_lowest_priority_with_no_real_time(self):
        out = os.path.join(self.tmp, "seen")
        t = Thumbs(os.path.join(self.tmp, "r"), rest=0, render_bin=self.script(
            "cat /proc/self/oom_score_adj > %s; nice >> %s; grep -i 'realtime priority' /proc/self/limits >> %s; env >> %s\n"
            % (out, out, out, out)))
        self.addCleanup(t.stop)
        work = tempfile.mkdtemp(dir=self.tmp)
        self.addCleanup(shutil.rmtree, work, True)
        t._run_render(os.path.join(work, "p.prog"), os.path.join(work, "o.jpg"), 5.0)
        with open(out) as f:
            seen = f.read().split("\n")
        self.assertEqual(seen[0], "1000")
        self.assertEqual(seen[1], "19")
        self.assertEqual(seen[2].split()[-2:], ["0", "0"])     # Max realtime priority: soft and hard 0
        self.assertIn("LIBGL_ALWAYS_SOFTWARE=1", seen)
        self.assertIn("LP_NUM_THREADS=1", seen)
        self.assertNotIn("DISPLAY", " ".join(seen))


REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BIN = os.environ.get("NXLX_RENDER_BIN") or os.path.join(REPO, "render", "mctl-render")


def _setup_without_idle():
    """SCHED_IDLE left out on a shared test machine (as RealMpvTest does): an idle-class process may wait a long
    time for a processor there, which says nothing about the picture."""
    real = os.sched_setscheduler if hasattr(os, "sched_setscheduler") else None
    if real is not None:
        os.sched_setscheduler = lambda *a: None
    try:
        _REAL_SETUP()
    finally:
        if real is not None:
            os.sched_setscheduler = real


_REAL_SETUP = thumbs_mod._render_child_setup


class GateTest(Base):
    """A shader's picture only while the screen shows nothing (D181): not started while something plays, stopped
    when a play starts and done later (not a failure), the opt-in, the first quiet moments after a start, the memory
    floor. Clip pictures keep their rule."""

    def setUp(self):
        super().setUp()
        self.shows = True
        self.free = None
        self.stops = []

    def gated(self, **kw):
        kw.setdefault("showing", lambda: self.shows)
        kw.setdefault("memory", lambda: self.free)
        kw.setdefault("idle_quiet", 0.3)
        return self.make(**kw)

    def script(self, body):
        path = os.path.join(self.tmp, "fake-render")
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + body)
        os.chmod(path, 0o755)
        return path

    def test_none_starts_while_something_plays_and_it_comes_once_the_screen_is_quiet(self):
        t = self.gated()
        path = self.shader("a.fs")
        self.assertIsNone(t.token(path))
        time.sleep(1.0)
        self.assertEqual(self.render.calls, [], "nothing drawn while the screen shows something")
        self.assertIsNone(t.token(path))
        self.shows = False
        stopped = time.monotonic()
        self.assertTrue(until(lambda: t.token(path) is not None, 10), "made once the screen is quiet")
        self.assertGreaterEqual(time.monotonic() - stopped, 0.25, "and only after the quiet time")

    def test_an_upload_on_a_quiet_screen_starts_at_once_with_no_quiet_time(self):
        self.shows = False
        t = self.gated(idle_quiet=30.0)                       # the backlog would wait 30 s
        backlog = self.shader("bundled.fs", CLOCK)
        t.token(backlog)
        path = self.shader("up.fs")
        started = time.monotonic()
        self.assertEqual(t.upload(path), "making")
        self.assertTrue(until(lambda: t.token(path) is not None, 5), "made at once")
        self.assertLess(time.monotonic() - started, 5)
        time.sleep(0.5)
        self.assertIsNone(t.token(backlog), "the backlog keeps its quiet time")
        self.assertEqual(t.upload(path), "made")

    def test_an_upload_while_something_plays_waits_and_says_so(self):
        t = self.gated(idle_quiet=0.8)
        path = self.shader("up.fs")
        self.assertEqual(t.upload(path), "pending")
        time.sleep(1.0)
        self.assertEqual(self.render.calls, [], "not drawn while the screen shows something")
        self.shows = False
        quiet = time.monotonic()
        self.assertTrue(until(lambda: t.token(path) is not None, 5), "made once the screen has shown nothing")
        self.assertGreaterEqual(time.monotonic() - quiet, 0.75, "it waited, so the quiet time holds for it")
        for doubt in (lambda: 1 / 0,):
            other = self.gated(showing=doubt)
            self.assertEqual(other.upload(self.shader("doubt.fs", CLOCK)), "pending", "a question in doubt: as showing")
        self.shows, self.busy = False, True
        self.assertEqual(self.gated().upload(self.shader("busy.fs", INPUTS)), "pending", "a transition runs")
        self.busy, self.free = False, thumbs_mod.SHADER_MEMORY_FLOOR - 1
        self.assertEqual(self.gated().upload(self.shader("low.fs", INPUTS + "// low\n")), "pending", "under the floor")

    def test_an_upload_stopped_once_keeps_the_quiet_time_after(self):
        """Short clips with short gaps: a stopped upload is not started again in every gap."""
        starts = os.path.join(self.tmp, "starts")
        bin_ = self.script("echo x >> %s\nexec sleep 60\n" % starts)
        self.shows = False
        t = Thumbs(self.folder, rest=0, quiet=0.0, render_bin=bin_, showing=lambda: self.shows, memory=lambda: None,
                   idle_quiet=1.5, log=self.log.append)
        self.addCleanup(t.stop)

        def count():
            try:
                with open(starts) as f:
                    return len(f.read().split())
            except OSError:
                return 0
        asked = time.monotonic()
        self.assertEqual(t.upload(self.shader("up.fs")), "making")
        self.assertTrue(until(lambda: count() == 1, 5))
        self.assertLess(time.monotonic() - asked, 1.4, "the first start needs no quiet time")
        self.shows = True                                     # a clip starts: the job is stopped
        self.assertTrue(until(lambda: t._child is None, 3))
        for _gap in range(2):                                 # 1 s gaps between short clips
            self.shows = False
            time.sleep(1.0)
            self.shows = True
            time.sleep(0.5)
        self.assertEqual(count(), 1, "not started again in a gap shorter than the quiet time")
        self.shows = False
        quiet = time.monotonic()
        self.assertTrue(until(lambda: count() == 2, 6))
        self.assertGreaterEqual(time.monotonic() - quiet, 1.4, "then it waits the quiet time like the others")

    def test_a_look_long_ago_does_not_count_for_the_quiet_time(self):
        self.shows = False
        t = self.gated(idle_quiet=1.0)
        a = self.shader("a.fs")
        t.token(a)
        self.assertTrue(until(lambda: t.token(a) is not None, 5))
        time.sleep(2.5)                                       # nobody asks: something may have played meanwhile
        b = self.shader("b.fs", CLOCK)
        asked = time.monotonic()
        t.token(b)
        self.assertTrue(until(lambda: t.token(b) is not None, 5))
        self.assertGreaterEqual(time.monotonic() - asked, 0.95, "the quiet time starts at the first look again")

    def test_after_making_stops_the_queued_shaders_are_not_started(self):
        self.shows, self.busy = False, True                   # a transition: nothing starts yet
        t = self.gated(idle_quiet=0.0)
        for i in range(3):
            t.token(self.shader("q%d.fs" % i, BRIGHT + "// %d\n" % i))
        t.upload(self.shader("up.fs", CLOCK))
        with t._lock:
            self.assertEqual(len(t._queue), 4)
            t._making_shaders = False                         # as after RENDER_FAULTS shaders in a row
        self.busy = False
        time.sleep(1.5)
        self.assertEqual(self.render.calls, [], "none of those queued is started")
        media = os.path.join(self.tmp, "media")
        os.makedirs(media)
        clip = os.path.join(media, "c.mp4")
        with open(clip, "wb") as f:
            f.write(b"clip")
        clip = os.path.realpath(clip)
        t.token(clip)
        self.assertTrue(until(lambda: t.token(clip) is not None, 10), "a clip still is")

    def test_an_upload_goes_ahead_of_the_bundled_backlog(self):
        self.shows = False
        self.render.gate = threading.Event()
        self.addCleanup(self.render.gate.set)
        t = self.gated(idle_quiet=0.0)
        backlog = [self.shader("b%d.fs" % i, BRIGHT + "// %d\n" % i) for i in range(5)]
        for p in backlog:
            t.token(p)
        self.assertTrue(until(lambda: self.render.running == 1, 5), "the first of the backlog is being drawn")
        up = self.shader("up.fs", CLOCK)
        self.assertEqual(t.upload(up), "making")
        with t._lock:
            self.assertEqual(t._queue[0][0], up, "first in the queue")
        t.token(backlog[3])                                   # a list read asks again: the upload stays first
        again = self.shader("b4.fs", BRIGHT + "// 4\n")
        self.assertEqual(t.upload(again), "making")           # an upload of one already queued moves to the front
        with t._lock:
            self.assertEqual([p for p, _k in t._queue][:2], [again, up])
        self.render.gate.set()
        self.assertTrue(until(lambda: all(t.token(p) for p in backlog + [up]), 10))
        made = t._made_at
        self.assertLess(made[disk_key(up)], made[disk_key(backlog[1])])
        self.assertLess(made[disk_key(again)], made[disk_key(up)])

    def test_a_clip_is_still_made_while_something_plays_and_a_shader_waits_beside_it(self):
        t = self.gated()
        media = os.path.join(self.tmp, "media")
        os.makedirs(media)
        clip = os.path.join(media, "c.mp4")
        with open(clip, "wb") as f:
            f.write(b"clip")
        clip = os.path.realpath(clip)
        path = self.shader("a.fs")
        t.token(path)
        t.token(clip)
        self.assertTrue(until(lambda: t.token(clip) is not None, 10), "the clip's picture is made during playback")
        self.assertEqual(self.render.calls, [])
        self.assertIsNone(t.token(path))

    def test_queued_shaders_never_keep_a_clip_out_of_the_queue(self):
        t = self.gated()
        for i in range(thumbs_mod.MAX_QUEUE + 5):
            t.token(self.shader("s%d.fs" % i, BRIGHT.replace("0.2", "0.%03d" % i)))
        media = os.path.join(self.tmp, "media")
        os.makedirs(media)
        clip = os.path.join(media, "c.mp4")
        with open(clip, "wb") as f:
            f.write(b"clip")
        clip = os.path.realpath(clip)
        t.token(clip)
        self.assertTrue(until(lambda: t.token(clip) is not None, 10))

    def test_the_opt_in_makes_them_during_playback(self):
        t = self.gated(always=True)
        path = self.shader("a.fs")
        t.token(path)
        self.assertTrue(until(lambda: t.token(path) is not None, 10))
        self.assertTrue(thumbs_mod.shader_always({"NXLX_SHADER_THUMBS": "always"}))
        for words in ({}, {"NXLX_SHADER_THUMBS": ""}, {"NXLX_SHADER_THUMBS": "on"}, {"NXLX_THUMBNAILS": "on"}):
            self.assertFalse(thumbs_mod.shader_always(words), words)

    def test_after_a_start_the_first_ones_wait_for_the_quiet_time(self):
        self.shows = False
        t = self.gated(idle_quiet=0.8)
        started = time.monotonic()
        path = self.shader("a.fs")
        t.token(path)
        self.assertTrue(until(lambda: t.token(path) is not None, 10))
        self.assertGreaterEqual(time.monotonic() - started, 0.75, "the screen counts as showing at the start")

    def test_a_fault_of_the_question_counts_as_showing(self):
        def broken():
            raise RuntimeError("the player does not answer")
        t = self.gated(showing=broken)
        path = self.shader("a.fs")
        t.token(path)
        time.sleep(1.0)
        self.assertEqual(self.render.calls, [])
        self.assertTrue(any("could not tell whether the screen shows something" in line for line in self.log))

    def test_under_the_memory_floor_it_waits_and_says_so_once(self):
        self.shows = False
        self.free = thumbs_mod.SHADER_MEMORY_FLOOR - 1
        t = self.gated(idle_quiet=0.0)
        path = self.shader("a.fs")
        t.token(path)
        time.sleep(1.0)
        self.assertEqual(self.render.calls, [])
        self.assertEqual(len([line for line in self.log if "a shader's picture needs" in line]), 1, self.log)
        self.free = thumbs_mod.SHADER_MEMORY_FLOOR * 4
        self.assertTrue(until(lambda: t.token(path) is not None, 10))
        self.assertGreater(thumbs_mod.memory_available() or 1, 0)

    def test_a_play_that_starts_stops_the_job_kills_its_group_and_it_is_done_later(self):
        self.shows = False
        starts = os.path.join(self.tmp, "starts")
        helper = os.path.join(self.tmp, "helper")
        # a program that never answers, with a second process in its group (as a renderer's helper would be)
        bin_ = self.script("echo x >> %s\nsleep 60 &\necho $! > %s\nexec sleep 60\n" % (starts, helper))
        t = Thumbs(self.folder, rest=0, quiet=0.0, render_bin=bin_, showing=lambda: self.shows, memory=lambda: None,
                   idle_quiet=0.2, log=self.log.append)
        self.addCleanup(t.stop)
        path = self.shader("a.fs")
        t.token(path)

        def count():
            try:
                with open(starts) as f:
                    return len(f.read().split())
            except OSError:
                return 0
        for n in (1, 2, 3):                                 # three plays, three stops
            self.assertTrue(until(lambda: count() >= n and t._child is not None, 10), "job %d started" % n)
            with open(helper) as f:
                pid = int(f.read())
            child = t._child
            self.shows = True
            shown = time.monotonic()
            self.assertTrue(until(lambda: child.poll() is not None and (not os.path.exists("/proc/%d" % pid) or _zombie(pid)),
                                  3), "stopped, its group too")
            took = time.monotonic() - shown
            self.stops.append(took)
            self.assertLess(took, 0.5, "stopped within half a second of the screen showing something")
            self.assertTrue(until(lambda: t._child is None, 3))
            key = disk_key(path)
            self.assertNotIn(key, t._failed)                # a stop is not a failure
            self.assertNotIn(key, t._retry)
            self.assertTrue(until(lambda: key in t._queued, 3), "queued again")
            time.sleep(0.6)
            self.assertEqual(count(), n, "not started again while something plays")
            self.shows = False
        self.assertTrue(until(lambda: count() >= 4, 10), "done later, when the screen is quiet again")
        self.assertNotIn(disk_key(path), t._failed)
        print("\n  a job stopped %.2f s at most after the screen showed something (%s)"
              % (max(self.stops), ", ".join("%.2f" % x for x in self.stops)))

    # --- an upload beside playback, on the boards where that was measured safe ------------------------------------
    def look(self):
        """The screen question, counted: a negative check waits for the worker to have asked, not for a time."""
        self.looks += 1
        return self.shows

    def busy_look(self):
        self.busy_looks += 1
        return self.busy

    def after(self, attr, n=2, timeout=10):
        """Wait until the worker has asked `attr` (looks, busy_looks) n times more."""
        start = getattr(self, attr)
        self.assertTrue(until(lambda: getattr(self, attr) >= start + n, timeout), "the worker asked again")

    def beside(self, **kw):
        self.looks = self.busy_looks = 0
        kw.setdefault("showing", self.look)
        kw.setdefault("busy", self.busy_look)
        kw.setdefault("beside_play", True)
        return self.gated(**kw)

    def counted(self, quiet=0.3, idle_quiet=30.0, beside_play=True):
        """A Thumbs with a stand-in mctl-render that never answers (so a job runs until it is stopped), and a count
        of its starts."""
        starts = os.path.join(self.tmp, "starts")
        bin_ = self.script("echo x >> %s\nexec sleep 60\n" % starts)
        self.looks = self.busy_looks = 0
        t = Thumbs(self.folder, rest=0, quiet=quiet, render_bin=bin_, showing=self.look, memory=lambda: None,
                   idle_quiet=idle_quiet, log=self.log.append, busy=self.busy_look, beside_play=beside_play)
        self.addCleanup(t.stop)

        def count():
            try:
                with open(starts) as f:
                    return len(f.read().split())
            except OSError:
                return 0
        return t, count

    def test_the_boards_an_upload_is_made_beside_playback_on(self):
        on = thumbs_mod.upload_beside_play
        self.assertTrue(on("pi4", {}, cpus=4))
        self.assertTrue(on("pi4", {}, cpus=8))
        self.assertFalse(on("pi4", {}, cpus=3), "a Pi 4 with 3 processors")
        for kind in ("pi5", "x86"):                           # not measured yet: the quiet-screen rule
            self.assertFalse(on(kind, {}, cpus=16), kind)
        for kind in ("pi3", "pi-other", "arm-other", None, "nothing"):
            self.assertFalse(on(kind, {}, cpus=16), kind)
        self.assertEqual(thumbs_mod.BESIDE_PLAY_KINDS, ("pi4",))
        self.assertTrue(on("pi4", {"NXLX_SHADER_THUMBS": "always"}, cpus=4))
        self.assertTrue(on("pi4", {"NXLX_SHADER_THUMBS": "on"}, cpus=4))
        for words in ("idle", " IDLE ", "Idle"):
            self.assertFalse(on("pi4", {"NXLX_SHADER_THUMBS": words}, cpus=16), "the switch forces the old way: %r" % words)
            self.assertTrue(thumbs_mod.shader_idle({"NXLX_SHADER_THUMBS": words}))
            self.assertFalse(thumbs_mod.shader_always({"NXLX_SHADER_THUMBS": words}))
        self.assertFalse(thumbs_mod.shader_idle({}))
        self.assertIsInstance(on("pi4", {}), bool)            # the processors of this machine

    def test_on_a_listed_board_an_upload_while_something_plays_is_made_at_once(self):
        t = self.beside(idle_quiet=30.0)                      # the screen shows something all along
        backlog = self.shader("bundled.fs", CLOCK)
        t.token(backlog)
        path = self.shader("up.fs")
        asked = time.monotonic()
        self.assertEqual(t.upload(path), "making")
        self.assertTrue(until(lambda: t.token(path) is not None, 5), "made beside playback")
        self.assertLess(time.monotonic() - asked, 5)
        self.after("looks")
        self.assertEqual(len(self.render.calls), 1, "the backlog keeps the quiet-screen gate")
        self.assertIsNone(t.token(backlog))
        self.assertEqual(t.upload(path), "made")
        self.free = thumbs_mod.SHADER_MEMORY_FLOOR - 1           # the memory floor holds beside playback too
        low = self.shader("low.fs", INPUTS)
        self.assertEqual(t.upload(low), "pending")
        self.after("looks")
        self.assertIsNone(t.token(low))
        self.free = None
        self.assertTrue(until(lambda: t.token(low) is not None, 5))

    def test_a_usb_copy_keeps_the_quiet_screen_rule_on_a_listed_board(self):
        t = self.beside(idle_quiet=0.3)
        path = self.shader("copied.fs")
        self.assertEqual(t.upload(path, beside=False), "pending")
        self.after("looks")
        self.assertEqual(self.render.calls, [], "not drawn while something plays")
        with t._lock:
            self.assertNotIn(disk_key(path), t._beside)
        self.shows = False
        self.assertTrue(until(lambda: t.token(path) is not None, 5), "made once the screen is quiet")

    def test_on_a_listed_board_a_play_does_not_stop_it_and_a_transition_does(self):
        self.shows = False
        t, count = self.counted()
        self.assertEqual(t.upload(self.shader("up.fs")), "making")
        self.assertTrue(until(lambda: count() == 1 and t._child is not None, 5))
        child = t._child
        self.shows = True                                     # a clip starts: the job goes on beside it
        self.after("busy_looks", 10)                          # the job looked for a stop ten times
        self.assertIsNone(child.poll(), "not stopped by the play")
        self.assertEqual(count(), 1)
        self.busy = True                                      # a transition: stopped at once, as a clip's is
        self.assertTrue(until(lambda: child.poll() is not None, 1.0), "stopped by the transition")
        self.assertTrue(until(lambda: t._child is None, 3))
        self.after("busy_looks", 3)
        self.assertEqual(count(), 1, "nothing starts during a transition")
        self.busy = False
        ended = time.monotonic()
        self.assertTrue(until(lambda: count() == 2, 5), "done again after it, still beside playback")
        self.assertGreaterEqual(time.monotonic() - ended, 0.25, "after the clips' quiet seconds")
        self.assertNotIn(disk_key(self.shader("up.fs")), t._failed)

    def test_transitions_close_together_do_not_start_it_again_and_again(self):
        """Transitions closer than the quiet seconds and a picture's time: after BESIDE_STOPS stops by a
        transition the upload waits for the quiet screen, so 8 transitions do not give 8 starts."""
        t, count = self.counted(quiet=0.0)
        self.shows = True                                     # playing all show long
        path = self.shader("up.fs")
        self.assertEqual(t.upload(path), "making")
        for n in range(8):
            if n < thumbs_mod.BESIDE_STOPS:
                self.assertTrue(until(lambda: count() == n + 1 and t._child is not None, 5), "start %d" % (n + 1))
            child = t._child
            self.busy = True
            if child is not None:
                self.assertTrue(until(lambda: child.poll() is not None and t._child is None, 3))
            self.after("busy_looks", 2)
            self.busy = False
            self.after("looks", 1)                            # the worker looked at the screen after the transition
        self.assertEqual(count(), thumbs_mod.BESIDE_STOPS, "started %d times, not 8" % count())
        with t._lock:
            self.assertNotIn(disk_key(path), t._beside)
            self.assertIn(disk_key(path), t._queued, "still queued, for the quiet screen")
        self.assertNotIn(disk_key(path), t._failed)

    def test_on_a_listed_board_a_job_that_is_not_an_upload_is_still_stopped_by_a_play(self):
        self.shows = False
        t, count = self.counted(quiet=0.0, idle_quiet=0.2)
        t.token(self.shader("bundled.fs"))
        self.assertTrue(until(lambda: count() == 1 and t._child is not None, 5), "the backlog starts on a quiet screen")
        child = t._child
        self.shows = True
        self.assertTrue(until(lambda: child.poll() is not None, 1.0), "stopped by the play")
        self.assertTrue(until(lambda: t._child is None, 3))
        self.after("looks", 3)
        self.assertEqual(count(), 1, "not started again while something plays")

    def test_replacing_a_shader_while_its_old_bytes_are_drawn_marks_only_the_new_bytes(self):
        self.shows = False
        t, count = self.counted(quiet=0.0, idle_quiet=0.2)
        path = self.shader("glow.fs", BRIGHT)
        old = disk_key(path)
        t.token(path)                                         # its old bytes, from a listing
        self.assertTrue(until(lambda: count() == 1 and t._child is not None, 5))
        self.shader("glow.fs", CLOCK)                         # replaced by an upload while the old bytes are drawn
        new = disk_key(path)
        self.assertEqual(t.upload(path), "making")
        with t._lock:
            self.assertIn(new, t._beside)
            self.assertNotIn(old, t._beside, "the stale job is not an upload's")
        self.assertFalse(t._job_beside)
        child = t._child
        self.shows = True
        self.assertTrue(until(lambda: child.poll() is not None, 1.0), "the stale job is stopped by a play")
        self.assertTrue(until(lambda: count() == 2, 5), "the new bytes are drawn beside playback")
        t.forget(path)                                        # a delete: no pass is left behind
        with t._lock:
            self.assertNotIn(new, t._beside)
        self.assertFalse(t._job_beside)

    def test_a_failed_upload_retry_returns_to_the_quiet_screen_rule(self):
        now = [1000.0]
        t = self.beside(clock=lambda: now[0], idle_quiet=0.3)
        self.render.ok = "error"                              # passing: tried again later
        path = self.shader("up.fs")
        self.assertEqual(t.upload(path), "making")
        self.assertTrue(until(lambda: disk_key(path) in t._retry, 5))
        with t._lock:
            self.assertNotIn(disk_key(path), t._beside)
        self.render.ok = "ok"
        now[0] += thumbs_mod.RETRY_WAITS[0] + 1
        t.token(path)                                         # a later listing asks for it again
        self.after("looks")
        self.assertEqual(len(self.render.calls), 1, "its retry waits for the quiet screen")
        self.shows = False
        self.assertTrue(until(lambda: t.token(path) is not None, 5))

    def test_on_a_listed_board_an_upload_during_a_transition_starts_after_it(self):
        self.busy = True
        t = self.beside()
        path = self.shader("up.fs")
        self.assertEqual(t.upload(path), "making", "it comes as soon as the transition ends")
        self.after("busy_looks", 4)
        self.assertEqual(self.render.calls, [])
        self.busy = False
        self.assertTrue(until(lambda: t.token(path) is not None, 5))

    def test_the_idle_switch_keeps_an_upload_waiting_for_the_quiet_screen(self):
        beside = thumbs_mod.upload_beside_play("pi4", {"NXLX_SHADER_THUMBS": "idle"}, cpus=4)
        t = self.beside(beside_play=beside, idle_quiet=0.3)
        path = self.shader("up.fs")
        self.assertEqual(t.upload(path), "pending")
        self.after("looks")
        self.assertEqual(self.render.calls, [], "the old rule: not while something plays")
        self.shows = False
        self.assertTrue(until(lambda: t.token(path) is not None, 5))

    def test_the_question_counts_a_silent_or_absent_player_as_showing(self):
        from mctl.player import Ipc
        import socket as socket_mod
        self.assertFalse(thumbs_mod.screen_quiet(Ipc(os.path.join(self.tmp, "none.sock")).batch))
        path = os.path.join(self.tmp, "deaf.sock")
        deaf = socket_mod.socket(socket_mod.AF_UNIX, socket_mod.SOCK_STREAM)
        deaf.bind(path)
        deaf.listen(8)
        self.addCleanup(deaf.close)
        held = []
        threading.Thread(target=lambda: held.append(deaf.accept()), daemon=True).start()   # accepts, never answers
        started = time.monotonic()
        self.assertFalse(thumbs_mod.screen_quiet(Ipc(path).batch))
        self.assertLess(time.monotonic() - started, thumbs_mod.QUESTION_SECONDS + 0.5, "a short wait")

    def test_the_question_says_quiet_only_on_a_clear_answer(self):
        quiet = [(True, 4242), (False, "property unavailable"), (True, True),
                 (True, [{"source": 1, "idle": True}, {"source": 2, "idle": True}]),
                 (True, [{"source": 1, "slot": 0, "kind": "", "state": "off"},
                         {"source": 1, "slot": 1, "kind": "filter", "state": "on"}])]
        ask = lambda answers: (lambda commands, wait=None: answers)
        self.assertTrue(thumbs_mod.screen_quiet(ask(quiet)))
        classic = quiet[:3] + [(False, "property not found"), (False, "property not found")]
        self.assertTrue(thumbs_mod.screen_quiet(ask(classic)))
        for i, other in ((0, (False, "no reply")), (1, (True, "/media/a.mp4")), (1, (False, "no reply")),
                         (2, (True, False)), (3, (True, [{"source": 2, "idle": False}])), (3, (False, "no reply")),
                         (4, (True, [{"source": 1, "slot": 0, "kind": "generator", "state": "on"}])),
                         (4, (True, [{"source": 2, "slot": 0, "kind": "generator", "state": "building"}])),
                         (4, (False, "no reply")), (4, (True, "nonsense"))):
            answers = list(quiet)
            answers[i] = other
            self.assertFalse(thumbs_mod.screen_quiet(ask(answers)), (i, other))
        self.assertFalse(thumbs_mod.screen_quiet(ask(quiet[:4])))

        def broken(commands, wait=None):
            raise RuntimeError("no")
        self.assertFalse(thumbs_mod.screen_quiet(broken))


def _zombie(pid):
    try:
        with open("/proc/%d/stat" % pid) as f:
            return f.read().rsplit(")", 1)[1].split()[0] == "Z"
    except OSError:
        return True


class RealRenderTest(unittest.TestCase):
    """Real pictures by the real mctl-render, headless on Mesa's software GPU."""

    def setUp(self):
        from tests.test_mctl_render import need_program
        need_program(self)
        self.tmp = tempfile.mkdtemp(prefix="mctl-shthumb-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.addCleanup(setattr, thumbs_mod, "JOB_SECONDS", thumbs_mod.JOB_SECONDS)
        thumbs_mod.JOB_SECONDS = 60.0

    def thumbs(self, **kw):
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0, quiet=0.0, render_bin=BIN, **kw)
        self.addCleanup(t.stop)
        self.assertTrue(t.shaders)
        return t

    def file(self, name, text):
        path = os.path.join(self.tmp, name)
        with open(path, "w") as f:
            f.write(text)
        return os.path.realpath(path)

    def program(self, text, name="p.prog"):
        work = tempfile.mkdtemp(dir=self.tmp)
        self.addCleanup(shutil.rmtree, work, True)
        path = os.path.join(work, name)
        with open(path, "w") as f:
            f.write(S.translate_native(S.parse(text, passes=True), thumbs_mod.SHADER_SIZE, offset=thumbs_mod.SHADER_TIME, speed=0.0))
        return path

    def pixels(self, text):
        """The picture the runner draws, as a PNG (the same runner and program; only the file's ending differs)."""
        from mctl.transitions import read_still
        t = self.thumbs()
        prog = self.program(text)
        out = os.path.join(os.path.dirname(prog), "o.png")
        self.assertEqual(t._run_render(prog, out, 60.0), "ok")
        w, h, px = read_still(out, thumbs_mod.SHADER_SIZE)
        return w, h, px

    def test_a_bright_shader_gives_a_bright_picture_of_the_size(self):
        t = self.thumbs()
        path = self.file("bright.fs", BRIGHT)
        t.token(path)
        self.assertTrue(until(lambda: t.token(path) is not None, 90), "a picture of a bright shader")
        data, _key = t.read(path)
        self.assertEqual(thumbs_mod.jpeg_size(data), (320, 180))
        w, h, px = self.pixels(BRIGHT)
        self.assertEqual((w, h), (320, 180))
        b, g, r = px[0], px[1], px[2]                        # premultiplied BGRA, opaque
        self.assertEqual((r, g, b), (255, 204, 51))
        self.assertTrue(all(px[i] == px[i % 4] for i in range(0, len(px), 997)), "flat, like the shader")

    def test_time_is_held_at_three_seconds(self):
        _w, _h, px = self.pixels(CLOCK)
        self.assertAlmostEqual(px[2], round(255 * thumbs_mod.SHADER_TIME / 10.0), delta=1)

    def test_a_bundled_shader_and_one_of_several_passes(self):
        """A shader with PASSES (which classic mpv cannot draw) gets its picture on either renderer: the first
        pass draws at half the size and the second shows it, so its red and green are the half size, 160 x 90."""
        from tests.test_native_shaders import HALF
        t = self.thumbs()
        paths = [os.path.join(REPO, "mctl", "shaders.d", "nxlx-tunnel.fs"), self.file("half.fs", HALF)]
        for p in paths:
            t.token(p)
        self.assertTrue(until(lambda: all(t.token(p) for p in paths), 120), "pictures of %s" % paths)
        _w, _h, px = self.pixels(HALF)
        self.assertEqual((px[2], px[1]), (round(255 * 0.16), round(255 * 0.09)))

    def test_a_shader_the_gpu_refuses_has_none(self):
        t = self.thumbs()
        path = self.file("broken.fs", BROKEN)
        log = []
        t.log = log.append
        t.token(path)
        self.assertTrue(until(t.idle, 60))
        self.assertIsNone(t.token(path))
        self.assertIn(disk_key(path), t._failed)
        self.assertTrue(any("GPU refused" in l for l in log), log)

    def test_a_shader_on_source_1_with_no_clip_counts_as_showing(self):
        """After a restart of the panel its record of the shader on Source 1 is gone: the renderer is asked."""
        from tests.test_mctl_render import Renderer
        from mctl.player import Ipc
        live = Renderer("--headless=640x360")
        self.addCleanup(live.close)
        ask = Ipc(live.sock).batch
        self.assertTrue(thumbs_mod.screen_quiet(ask), "nothing on it yet")
        live.ipc.request("mctl-shader", "load", 1, 0, self.program(BRIGHT), wait=10.0)
        self.assertEqual([(r["source"], r["slot"], r["kind"], r["state"]) for r in live("get_property", "mctl-shaders")][:1],
                         [(1, 0, "generator", "on")])
        self.assertFalse(thumbs_mod.screen_quiet(ask), "a generator on Source 1")
        live.ipc.request("mctl-shader", "clear", 1, 0, wait=10.0)
        self.assertTrue(live.wait(lambda: thumbs_mod.screen_quiet(ask), 5.0), "quiet again once it is cleared")

    def test_the_output_is_untouched_and_drops_no_frame(self):
        """A second mctl-render stands for the node's output, drawing a flat generator. Its picture is the same
        before and after, and its flips while pictures are made are printed beside the quiet stretches' (information only). The
        pictures run at nice 19 without SCHED_IDLE here (a shared test machine; on a node SCHED_IDLE as well)."""
        from tests.test_mctl_render import Renderer
        from tests.test_native_shaders import FLAT
        self.addCleanup(setattr, thumbs_mod, "_render_child_setup", _REAL_SETUP)
        thumbs_mod._render_child_setup = _setup_without_idle
        live = Renderer("--headless=1280x720")
        self.addCleanup(live.close)
        live("set_property", "fbo-format", "rgba8")
        live("loadfile", S.carrier_url((1280, 720), False), "replace")
        live.wait(lambda: live.playing() is not None)
        prog = self.program(FLAT)
        live.ipc.request("mctl-shader", "load", 1, 0, prog, wait=10.0)
        time.sleep(1.0)
        before = live.capture()
        slot_before = live("get_property", "mctl-shaders")[0]

        def flips():
            return live("get_property", "mctl-render")["flips"]
        t = self.thumbs()
        files = [self.file("s%d.fs" % i, BRIGHT + "// %d\n" % i) for i in range(4)]
        quiet = busy = qs = bs = 0.0
        made = 0
        for f in files:
            a, s = flips(), time.monotonic()
            time.sleep(1.5)
            quiet += flips() - a
            qs += time.monotonic() - s
            a, s = flips(), time.monotonic()
            t.token(f)
            self.assertTrue(until(lambda: t.token(f) is not None, 60))
            made += 1
            busy += flips() - a
            bs += time.monotonic() - s
        after = live.capture()
        slot_after = live("get_property", "mctl-shaders")[0]
        print("\n  output flips a second at 1280 x 720: %.1f quiet, %.1f while %d pictures were made (%.2f s each)"
              % (quiet / qs, busy / bs, made, bs / made))
        self.assertEqual(before, after)                       # the same picture: no layer changed
        self.assertEqual(slot_before.get("rebuilds"), slot_after.get("rebuilds"))     # no new build
        self.assertEqual(slot_before.get("state"), slot_after.get("state"))
        # the frame rate is information only: a shared test machine says nothing about a node's


class RouteTest(ServerBase):
    """GET /api/shaders/thumb, the keys in GET /api/shaders and GET /api/pads, delete and upload."""

    def setUp(self):
        super().setUp()
        self.render = FakeRender()
        self.shows = False
        self.api.thumbs = Thumbs(os.path.join(self.tmp, "thumbs"), run=FakeMpv(), rest=0, quiet=0.0, render=self.render,
                                 showing=lambda: self.shows)
        self.addCleanup(self.api.thumbs.stop)
        self.full = self.pair()[0]
        self.api.registry.set_enabled("shaders", True)

    def test_every_shader_is_asked_for_at_the_start(self):
        n = self.api.shaders.queue_thumbs()
        bundled = [x for x in self.call("GET", "/api/shaders", token=self.full)[1]["shaders"] if not x.get("error")]
        self.assertEqual(n, len(bundled))
        self.assertGreater(n, 30)
        self.assertTrue(until(lambda: len(self.render.calls) >= n, 30), (len(self.render.calls), n))
        self.api.registry.set_enabled("shaders", False)
        self.assertEqual(self.api.shaders.queue_thumbs(), 0)

    def guest(self):
        st, body, _ = self.call("POST", "/api/devices/invite", {"name": "g", "role": "view"}, token=self.full)
        self.assertEqual(st, 200, body)
        return body["token"]

    def upload(self, name, text=BRIGHT, replace=False):
        st, body, _ = self.call("POST", "/api/shaders", {"action": "upload", "name": name, "source": text, "replace": replace},
                                token=self.full)
        self.assertEqual(st, 200, body)
        return body

    def keys(self, token=None):
        st, body, _ = self.call("GET", "/api/shaders", token=token or self.full)
        self.assertEqual(st, 200, body)
        return {s["id"]: s.get("thumb") for s in body["shaders"]}

    def test_an_upload_while_something_plays_says_pending_and_the_list_then_carries_the_key(self):
        self.shows = True
        body = self.upload("glow.fs")
        self.assertEqual(body["uploaded"]["thumb"], "pending")
        self.assertEqual(body["uploaded"]["thumb_when"], "not playing")     # made while the screen shows nothing
        self.shows = False
        self.assertTrue(until(self.api.thumbs.idle))
        key = self.keys()["glow.fs"]
        self.assertRegex(key, "^[0-9a-f]{32}$")
        guest = self.guest()
        st, data, r = self.call("GET", "/api/shaders/thumb?id=glow.fs&v=" + key, token=guest)
        self.assertEqual((st, data), (200, fake_jpeg()))
        self.assertEqual(r.getheader("Content-Type"), "image/jpeg")
        self.assertEqual(r.getheader("Cache-Control"), "private, max-age=31536000, immutable")
        self.assertEqual(r.getheader("ETag"), '"%s"' % key)
        self.assertEqual(self.call("GET", "/api/shaders/thumb?id=glow.fs&v=" + key)[0], 401)

    def test_an_upload_on_a_quiet_screen_says_making_and_comes_at_once(self):
        body = self.upload("glow.fs")
        self.assertEqual(body["uploaded"]["thumb"], "making")
        self.assertNotIn("thumb_when", body["uploaded"])
        self.assertTrue(until(lambda: self.keys()["glow.fs"] is not None, 5))
        self.assertEqual(self.upload("glow.fs", replace=True)["uploaded"]["thumb"], "made")    # the same bytes

    def test_a_list_says_when_no_picture_comes_soon(self):
        self.render.ok = ("failed", "the GPU refused the shader: 0:1: error")
        self.upload("bad.fs", BROKEN)
        self.assertTrue(until(self.api.thumbs.idle))
        st, body, _ = self.call("GET", "/api/shaders", token=self.full)
        row = [s for s in body["shaders"] if s["id"] == "bad.fs"][0]
        self.assertIs(row.get("thumb_failed"), True, row)
        self.render.ok = "error"                              # passing: none comes soon either, until its next try
        self.upload("later.fs", CLOCK)
        self.assertTrue(until(self.api.thumbs.idle))
        st, body, _ = self.call("GET", "/api/shaders", token=self.full)
        row = [s for s in body["shaders"] if s["id"] == "later.fs"][0]
        self.assertIs(row.get("thumb_failed"), True, row)
        self.render.ok = "ok"
        self.upload("good.fs", INPUTS)
        self.assertTrue(until(lambda: self.keys()["good.fs"] is not None, 5))
        st, body, _ = self.call("GET", "/api/shaders", token=self.full)
        self.assertNotIn("thumb_failed", [s for s in body["shaders"] if s["id"] == "good.fs"][0])

    def test_on_a_listed_board_an_upload_while_something_plays_says_making_and_comes(self):
        self.shows = True
        self.api.thumbs.beside_play = True
        body = self.upload("glow.fs")
        self.assertEqual(body["uploaded"]["thumb"], "making")
        self.assertNotIn("thumb_when", body["uploaded"])
        self.assertTrue(until(lambda: self.keys()["glow.fs"] is not None, 5), "made while the screen shows something")
        self.api.thumbs.memory = lambda: thumbs_mod.SHADER_MEMORY_FLOOR - 1
        body = self.upload("low.fs", CLOCK)
        self.assertEqual(body["uploaded"]["thumb"], "pending")
        self.assertNotIn("thumb_when", body["uploaded"], "it waits for memory, not for the screen")

    def test_on_a_listed_board_a_usb_copy_keeps_the_quiet_screen_rule(self):
        """A copy from a USB drive goes through Api.upload too, but only the panel's upload gets the pass."""
        self.shows = True
        self.api.thumbs.beside_play = True
        # the copy says it is one: the USB route calls Api.upload with usb=True
        stick = os.path.join(self.tmp, "usb")
        os.makedirs(os.path.join(stick, "STICK"))
        with open(os.path.join(stick, "STICK", "show.mp4"), "w") as f:
            f.write("clip")
        self.api.usb_root = stick
        seen = []
        self.api.upload = lambda *a, **kw: seen.append(kw) or {"name": "show.mp4", "size": 4, "uploaded": {}}
        st, body, _ = self.call("POST", "/api/media/import", {"usb": "STICK/show.mp4"}, token=self.full)
        self.assertEqual(st, 200, body)
        self.assertTrue(until(lambda: seen, 5))
        self.assertIs(seen[0].get("usb"), True, seen)
        del self.api.upload

        def store(name, text, usb):                           # what Api.upload then says of a stored shader
            path = os.path.join(self.tmp, name)
            with open(path, "w") as f:
                f.write(text)
            return self.api._uploaded(name, len(text), path, usb=usb)
        copied = store("copied.fs", CLOCK, True)
        self.assertEqual(copied.get("thumb"), "pending", copied)
        self.assertEqual(copied.get("thumb_when"), "not playing")
        panel = store("sent.fs", INPUTS, False)
        self.assertEqual(panel.get("thumb"), "making", panel)
        self.assertNotIn("thumb_when", panel)
        self.assertTrue(until(lambda: len(self.render.calls) == 1, 5), "the panel's upload is drawn beside playback")
        self.assertIn("level", self.render.programs[0], "and it is the panel's, not the copy")
        with self.api.thumbs._lock:
            keys = {k for _p, k in self.api.thumbs._queue}
            self.assertFalse(keys & self.api.thumbs._beside, "the copy has no pass")
        self.assertEqual(len(self.render.calls), 1)
        self.shows = False
        self.assertTrue(until(lambda: len(self.render.calls) == 2, 5), "the copy comes on a quiet screen")

    def test_with_the_opt_in_the_upload_does_not_say_when(self):
        self.shows = True
        self.api.thumbs.always = True
        self.assertNotIn("thumb_when", self.upload("glow.fs")["uploaded"])

    def test_bundled_shaders_are_asked_for_by_a_listing(self):
        self.keys()
        self.assertTrue(until(self.api.thumbs.idle, 30))
        keys = self.keys()
        bundled = [k for k in keys if k.startswith("nxlx-")]
        self.assertTrue(bundled)
        self.assertTrue(all(keys[k] for k in bundled[:10]), keys)     # at most MAX_QUEUE per listing

    def test_a_shader_pad_carries_its_key_and_a_delete_takes_it_away(self):
        self.upload("glow.fs")
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 0, "label": "", "shader": "glow.fs"}, token=self.full)
        self.assertEqual(st, 200, body)
        self.call("GET", "/api/pads", token=self.full)
        self.assertTrue(until(self.api.thumbs.idle))
        st, pads, _ = self.call("GET", "/api/pads", token=self.guest())
        key = pads["shader_thumbs"]["glow.fs"]
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "thumbs", key + ".jpg")))
        st, body, _ = self.call("POST", "/api/shaders", {"action": "delete", "id": "glow.fs"}, token=self.full)
        self.assertEqual(st, 200, body)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "thumbs", key + ".jpg")))
        self.assertEqual(self.call("GET", "/api/shaders/thumb?id=glow.fs", token=self.full)[0], 404)

    def test_a_replaced_upload_gets_a_new_key(self):
        self.upload("glow.fs")
        self.keys()
        self.assertTrue(until(self.api.thumbs.idle))
        old = self.keys()["glow.fs"]
        self.upload("glow.fs", CLOCK, replace=True)
        self.assertTrue(until(self.api.thumbs.idle))
        new = self.keys()["glow.fs"]
        self.assertTrue(new and new != old)

    def test_only_shaders_of_the_library(self):
        for sid in ("../x.fs", "/etc/passwd", "nothere.fs", "", "a.mp4", "..%2Fx.fs"):
            st, _b, _ = self.call("GET", "/api/shaders/thumb?id=" + sid, token=self.full)
            self.assertIn(st, (400, 404), sid)

    def test_no_pictures_where_shaders_are_off_or_none_are_made(self):
        self.upload("glow.fs")
        self.api.thumbs.stop()
        for t in (None, Thumbs(os.path.join(self.tmp, "off"), enabled=False, render=self.render),
                  Thumbs(os.path.join(self.tmp, "norender"), render_bin=os.path.join(self.tmp, "nothere"))):
            self.api.thumbs = t
            self.assertEqual(set(self.keys().values()), {None})
            st, body, _ = self.call("GET", "/api/shaders/thumb?id=glow.fs", token=self.full)
            self.assertEqual((st, body.get("error")), (404, "this node makes no shader thumbnails"))
            self.assertNotIn("thumb", self.upload("other%d.fs" % id(t), BRIGHT, replace=True)["uploaded"])
            st, pads, _ = self.call("GET", "/api/pads", token=self.full)
            self.assertNotIn("shader_thumbs", pads)


if __name__ == "__main__":
    unittest.main()
