# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The thumbnails of clips and stills (D166, mctl/thumbs.py) and GET /api/media/thumb.

Most tests give the cache a stand-in for mpv that writes a small JPEG, so they judge the cache, the queue and the
route. RunTest runs the real runner with a script in mpv's place; RealMpvTest makes real thumbnails with the real mpv
from generated media, when mpv is there."""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import threading
import time
import unittest
import zlib

from mctl import thumbs as thumbs_mod
from mctl.thumbs import Thumbs
from tests.test_server import ServerBase


def fake_jpeg(width=320, height=180):
    """A JPEG's header with a frame of this size: enough for the checks, which decode nothing."""
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01"
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00" + sof + b"\xff\xd9"


def png_head(width=640, height=360, bits=8, colour=2):
    """A PNG's signature and IHDR chunk: what the size check reads."""
    ihdr = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([bits, colour]) + b"\x00\x00\x00"
    return b"\x89PNG\r\n\x1a\n" + len(ihdr).to_bytes(4, "big") + b"IHDR" + ihdr + zlib.crc32(b"IHDR" + ihdr).to_bytes(4, "big")


def until(test, seconds=10.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if test():
            return True
        time.sleep(0.02)
    return test()


class Clock:
    """A clock the test moves."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class FakeMpv:
    """Stands in for one run of mpv: writes `out` (or nothing) into the output folder and answers `ok` (True, False
    or one of the runner's words), or raises `raises`."""

    def __init__(self):
        self.calls = []
        self.ok = True
        self.out = fake_jpeg()
        self.raises = None
        self.before = None           # called with the file's path before the answer
        self.gate = None             # an Event the run waits on, to hold the worker in the middle of a job
        self.lock = threading.Lock()

    def __call__(self, args, timeout):
        with self.lock:
            self.calls.append(args)
        if self.gate is not None:
            self.gate.wait(10)
        if self.before is not None:
            self.before(args[-1])
        if self.raises is not None:
            raise self.raises
        outdir = [a for a in args if a.startswith("--vo-image-outdir=")][0].split("=", 1)[1]
        if self.out is not None:
            with open(os.path.join(outdir, "00000001.jpg"), "wb") as f:
                f.write(self.out)
        return self.ok

    def paths(self):
        with self.lock:
            return [a[-1] for a in self.calls]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.media = os.path.join(self.tmp, "video")
        os.makedirs(self.media)
        self.folder = os.path.join(self.tmp, "state", "thumbs")
        self.mpv = FakeMpv()
        self.busy = False
        self.clock = Clock()
        self.t = self.make()

    def make(self, **kw):
        kw.setdefault("clock", self.clock)
        kw.setdefault("quiet", 0.2)                     # QUIET_SECONDS has its own test
        kw.setdefault("busy", lambda: self.busy)
        self.log = getattr(self, "log", [])
        kw.setdefault("log", self.log.append)
        t = Thumbs(self.folder, run=self.mpv, rest=0, **kw)
        self.addCleanup(t.stop)
        return t

    def file(self, name, data=None):
        path = os.path.join(self.media, name)
        if data is None:
            data = png_head() if name.endswith(".png") else b"x" * 100
        with open(path, "wb") as f:
            f.write(data)
        return os.path.realpath(path)

    def made(self, t, path):
        self.assertIsNone(t.token(path))
        self.assertTrue(until(t.idle), "the worker should finish")
        key = t.token(path)
        self.assertIsNotNone(key)
        return key

    def settle(self, t, path):
        """Ask for it and let the worker finish: answers the key or None."""
        t.token(path)
        self.assertTrue(until(t.idle), "the worker should finish")
        return t.token(path)

    def on_disk_failed(self):
        try:
            with open(os.path.join(self.folder, thumbs_mod.INDEX)) as f:
                return json.load(f)["failed"]
        except FileNotFoundError:
            return {}

    def jpgs(self):
        return sorted(n for n in os.listdir(self.folder) if n.endswith(".jpg"))


class CacheTest(Base):
    def test_a_listing_never_waits_and_the_thumbnail_comes_later(self):
        path = self.file("a.mp4")
        self.mpv.gate = threading.Event()
        started = time.monotonic()
        self.assertIsNone(self.t.token(path))           # asked for, not waited for
        self.assertLess(time.monotonic() - started, 0.5)
        self.assertIsNone(self.t.read(path))
        self.mpv.gate.set()
        self.assertTrue(until(self.t.idle))
        data, key = self.t.read(path)
        self.assertEqual(data, fake_jpeg())
        self.assertTrue(os.path.isfile(os.path.join(self.folder, key + ".jpg")))

    def test_made_once_and_kept_across_a_restart(self):
        path = self.file("a.mp4")
        key = self.made(self.t, path)
        for _ in range(5):
            self.assertEqual(self.t.token(path), key)
        self.assertEqual(len(self.mpv.calls), 1)
        self.t.stop()
        again = self.make()
        self.assertEqual(again.token(path), key)
        self.assertEqual(len(self.mpv.calls), 1, "a restart makes nothing again")

    def test_a_new_inode_keeps_the_key_and_the_picture(self):
        """A drive mounted again (exFAT gives new inode numbers): same path, size and modified time."""
        path = self.file("a.mp4")
        key = self.made(self.t, path)
        before = os.stat(path)
        tmp = path + ".copy"
        shutil.copyfile(path, tmp)
        os.utime(tmp, ns=(before.st_atime_ns, before.st_mtime_ns))
        os.replace(tmp, path)
        after = os.stat(path)
        self.assertNotEqual(after.st_ino, before.st_ino)
        self.assertEqual(thumbs_mod.key_of(path, after), key)
        self.assertEqual(self.t.token(path), key)
        self.assertEqual(self.jpgs(), [key + ".jpg"])
        self.assertEqual(len(self.mpv.calls), 1)

    def test_one_at_a_time_in_order(self):
        paths = [self.file("%d.mp4" % i) for i in range(4)]
        self.mpv.gate = threading.Event()
        for p in paths:
            self.t.token(p)
            self.t.token(p)                             # asked twice, queued once
        self.assertTrue(until(lambda: len(self.mpv.calls) == 1))
        time.sleep(0.1)
        self.assertEqual(len(self.mpv.calls), 1, "the second waits for the first")
        self.mpv.gate.set()
        self.assertTrue(until(self.t.idle))
        self.assertEqual(self.mpv.paths(), paths)

    def test_a_replaced_file_gets_a_new_thumbnail_and_the_old_one_goes(self):
        path = self.file("a.mp4")
        old = self.made(self.t, path)
        tmp = path + ".new"
        with open(tmp, "wb") as f:
            f.write(b"y" * 300)
        os.replace(tmp, path)                           # as an upload with Replace does
        self.assertIsNone(self.t.token(path), "the old picture is not shown for the new file")
        self.assertFalse(os.path.exists(os.path.join(self.folder, old + ".jpg")))
        self.assertTrue(until(self.t.idle))
        new = self.t.token(path)
        self.assertNotIn(new, (None, old))
        self.assertEqual(self.jpgs(), [new + ".jpg"])

    def test_forget_removes_it_at_once_and_a_file_gone_elsewhere_keeps_its_picture(self):
        a, b = self.file("a.mp4"), self.file("b.png")
        ka, kb = self.made(self.t, a), self.made(self.t, b)
        os.unlink(a)
        self.t.forget(a)                                # deleted from the panel
        self.assertFalse(os.path.exists(os.path.join(self.folder, ka + ".jpg")))
        os.unlink(b)                                    # gone some other way: it may be on a drive that is out
        self.t.sweep_now()
        self.assertTrue(os.path.exists(os.path.join(self.folder, kb + ".jpg")))

    def test_a_second_drive_at_the_same_place_keeps_the_first_drives_pictures(self):
        drive = os.path.join(self.tmp, "media")         # every media drive is mounted here
        os.makedirs(drive)
        a = os.path.join(drive, "a.mp4")
        with open(a, "wb") as f:
            f.write(b"drive A")
        ka = self.made(self.t, a)
        was = os.stat(a)
        os.unlink(a)                                    # drive A out, drive B in: same folder, other files
        b = os.path.join(drive, "b.mp4")
        with open(b, "wb") as f:
            f.write(b"drive B")
        kb = self.made(self.t, b)
        self.t.sweep_now()
        self.assertEqual(self.jpgs(), sorted([ka + ".jpg", kb + ".jpg"]))
        os.unlink(b)
        with open(a, "wb") as f:                        # drive A back
            f.write(b"drive A")
        os.utime(a, ns=(was.st_atime_ns, was.st_mtime_ns))
        self.assertEqual(self.t.token(a), ka, "drive A's picture is shown again, nothing made again")
        self.assertEqual(len(self.mpv.calls), 2)
        self.assertTrue(os.path.exists(os.path.join(self.folder, kb + ".jpg")), "drive B's picture is kept too")

    def test_pictures_of_gone_files_make_room_oldest_first(self):
        t = self.make(max_files=3)
        old = [self.file("old%d.mp4" % i) for i in range(3)]
        keys = [self.made(t, p) for p in old]
        with t._lock:
            for i, k in enumerate(keys):
                t._made_at[k] = 100.0 + i                # old0 is the oldest
        os.unlink(old[0])
        os.unlink(old[1])
        new = self.file("new0.mp4")
        kn = self.made(t, new)
        self.assertEqual(self.jpgs(), sorted([keys[1] + ".jpg", keys[2] + ".jpg", kn + ".jpg"]),
                         "the oldest picture of a gone file went, and only it")
        self.assertEqual(t.token(old[2]), keys[2], "a picture of a file that is there is never removed for room")

    def test_a_cache_full_of_pictures_of_gone_files_makes_room_for_present_ones(self):
        t = self.make(max_files=5)
        gone = [self.file("g%d.mp4" % i) for i in range(5)]
        for p in gone:
            self.made(t, p)
        for p in gone:
            os.unlink(p)
        t.sweep_now()
        self.assertEqual(len(self.jpgs()), 5, "kept while nothing needs the room")
        present = [self.file("p%d.mp4" % i) for i in range(5)]
        for p in present:
            t.token(p)
        self.assertTrue(until(t.idle))
        self.assertEqual(len([p for p in present if t.token(p)]), 5)
        self.assertEqual(len(self.jpgs()), 5)

    def test_a_drive_that_is_out_keeps_its_thumbnails(self):
        drive = os.path.join(self.tmp, "drive", "loops")
        os.makedirs(drive)
        path = os.path.join(drive, "a.mp4")
        with open(path, "wb") as f:
            f.write(b"z" * 10)
        key = self.made(self.t, path)
        shutil.rmtree(os.path.join(self.tmp, "drive"))      # the folder is gone with the drive
        self.t.sweep_now()
        self.assertTrue(os.path.exists(os.path.join(self.folder, key + ".jpg")))

    def test_mpvs_own_error_on_a_readable_file_is_kept_until_the_file_changes(self):
        path = self.file("bad.mp4")
        self.mpv.ok = False
        self.assertIsNone(self.settle(self.t, path))
        for _ in range(5):
            self.assertIsNone(self.t.token(path))
        self.clock.now += 10000
        self.assertIsNone(self.t.token(path))
        time.sleep(0.1)
        self.assertEqual(len(self.mpv.calls), 2, "a tenth of the way in, then from the start")
        self.t.stop()
        again = self.make()
        self.assertIsNone(again.token(path))
        time.sleep(0.1)
        self.assertEqual(len(self.mpv.calls), 2, "nor after a restart")
        self.mpv.ok = True
        with open(path, "ab") as f:
            f.write(b"more")
        self.assertIsNotNone(self.settle(again, path))
        self.assertEqual(len(self.mpv.calls), 3)

    def test_a_clip_with_no_picture_at_a_tenth_is_tried_from_its_start(self):
        """mpv ended well but wrote nothing (a seek past the end of a file that gets its length wrong), or ended
        with its own error there: the second run has no --start, and its picture is kept."""
        for i, first in enumerate(((True, None), (False, None), (True, fake_jpeg(427, 240)))):
            calls = len(self.mpv.calls)
            answers = [first, (True, fake_jpeg())]

            def before(_path):
                self.mpv.ok, self.mpv.out = answers.pop(0)
            self.mpv.before = before
            path = self.file("long%d.mp4" % i)
            self.assertIsNotNone(self.settle(self.t, path), first)
            runs = self.mpv.calls[calls:]
            self.assertEqual(len(runs), 2, first)
            self.assertIn("--start=10%", runs[0])
            self.assertFalse(any(a.startswith("--start") for a in runs[1]), runs[1])
            self.assertEqual(thumbs_mod.jpeg_size(self.t.read(path)[0]), (320, 180))
        self.mpv.before = None
        still = self.file("s.png")
        self.mpv.out = None
        calls = len(self.mpv.calls)
        self.assertIsNone(self.settle(self.t, still))
        self.assertEqual(len(self.mpv.calls) - calls, 1, "a still is tried once")

    def test_a_timeout_at_a_tenth_is_passing_and_not_tried_from_the_start_at_once(self):
        self.mpv.ok = "timeout"
        path = self.file("slow.mp4")
        self.assertIsNone(self.settle(self.t, path))
        self.assertEqual(len(self.mpv.calls), 1)
        self.assertNotIn(thumbs_mod.key_of(path, os.stat(path)), self.t._failed)

    def test_what_mpv_wrote_is_checked_and_a_bad_picture_is_kept_as_failed(self):
        cases = [(b"not a jpeg", "not a JPEG"), (fake_jpeg(640, 360), "too wide"), (fake_jpeg(200, 400), "too tall"),
                 (fake_jpeg() + b"\0" * thumbs_mod.THUMB_MAX_BYTES, "too big"), (None, "nothing written")]
        for i, (out, why) in enumerate(cases):
            self.mpv.out = out
            path = self.file("c%d.mp4" % i)
            self.assertIsNone(self.settle(self.t, path), why)
            self.assertIn(thumbs_mod.key_of(path, os.stat(path)), self.t._failed, why)
        self.assertEqual(self.jpgs(), [])

    def passing(self, setup, why):
        """One passing failure: not kept as failed, tried again after its wait, TRIES times at most, and not
        written in the index."""
        path = self.file("p.mp4")
        key = thumbs_mod.key_of(path, os.stat(path))
        setup(path)
        self.assertIsNone(self.settle(self.t, path), why)
        self.assertNotIn(key, self.t._failed, why)
        self.assertEqual(len(self.mpv.calls), 1, why)
        self.t.token(path)                              # too soon
        time.sleep(0.05)
        self.assertEqual(len(self.mpv.calls), 1, why + ": not before its wait")
        for n in (2, 3):
            self.clock.now += thumbs_mod.RETRY_WAITS[-1] + 1
            if os.path.exists(path):
                setup(path)
            self.settle(self.t, path)
            self.assertEqual(len(self.mpv.calls), n, why)
        self.clock.now += 100000
        self.t.token(path)
        time.sleep(0.05)
        self.assertEqual(len(self.mpv.calls), thumbs_mod.TRIES, why + ": TRIES at most")
        self.t.stop()
        self.assertEqual(self.on_disk_failed(), {}, why + ": not kept on disk")
        again = self.make()
        self.mpv.ok, self.mpv.raises, self.mpv.before = True, None, None
        if not os.path.exists(path):
            path = self.file("p.mp4")
        self.assertIsNotNone(self.settle(again, path), why + ": tried again after a restart")

    def test_a_timeout_is_passing(self):
        self.passing(lambda p: setattr(self.mpv, "ok", "timeout"), "timeout")

    def test_mpv_that_could_not_start_is_passing(self):
        self.passing(lambda p: setattr(self.mpv, "ok", "error"), "could not start")

    def test_an_error_of_this_code_is_passing(self):
        self.passing(lambda p: setattr(self.mpv, "raises", RuntimeError("boom")), "an exception")

    def test_a_drive_pulled_during_the_job_is_passing(self):
        path = self.file("p.mp4")
        key = thumbs_mod.key_of(path, os.stat(path))
        self.mpv.ok = False
        self.mpv.before = os.unlink                     # mpv fails because the file went away under it
        self.assertIsNone(self.settle(self.t, path))
        self.assertNotIn(key, self.t._failed)
        self.assertEqual(self.t._retry[key][0], 1)
        self.t.stop()
        self.assertEqual(self.on_disk_failed(), {})

    @unittest.skipIf(os.geteuid() == 0, "root writes a read-only folder")
    def test_a_state_folder_that_cannot_be_written_is_passing(self):
        def read_only(path):
            os.makedirs(self.folder, exist_ok=True)
            os.chmod(self.folder, stat.S_IRUSR | stat.S_IXUSR)
            self.addCleanup(os.chmod, self.folder, 0o750)
        path = self.file("p.mp4")
        read_only(path)
        self.assertIsNone(self.settle(self.t, path))
        self.assertEqual(self.mpv.calls, [], "mpv is not run without a folder to write to")
        self.assertNotIn(thumbs_mod.key_of(path, os.stat(path)), self.t._failed)
        self.assertEqual(self.t._retry[thumbs_mod.key_of(path, os.stat(path))][0], 1)
        os.chmod(self.folder, 0o750)
        self.clock.now += thumbs_mod.RETRY_WAITS[0] + 1
        self.assertIsNotNone(self.settle(self.t, path))

    def test_a_job_stopped_for_a_transition_is_done_again_and_not_counted(self):
        path = self.file("a.mp4")
        answers = ["again", True]
        self.mpv.before = lambda p: setattr(self.mpv, "ok", answers.pop(0))
        self.assertTrue(until(lambda: self.t.token(path) is not None, 5))
        self.assertEqual(len(self.mpv.calls), 2)
        self.assertNotIn(thumbs_mod.key_of(path, os.stat(path)), self.t._retry)

    def test_nothing_is_made_while_a_transition_runs(self):
        path = self.file("a.mp4")
        self.busy = True
        self.t.token(path)
        time.sleep(0.3)
        self.assertEqual(self.mpv.calls, [])
        self.busy = False
        self.assertTrue(until(lambda: self.t.token(path) is not None, 5))

    def test_nothing_starts_until_transitions_have_been_quiet(self):
        self.assertEqual(thumbs_mod.QUIET_SECONDS, 5.0)
        t = self.make(quiet=1.0)
        path = self.file("a.mp4")
        self.busy = True
        t.token(path)
        time.sleep(0.4)
        self.busy = False
        ended = time.monotonic()
        self.assertTrue(until(lambda: len(self.mpv.calls) == 1, 10))
        self.assertGreaterEqual(time.monotonic() - ended, 0.6, "not before the quiet time")

    def test_a_job_stopped_twice_goes_to_the_back(self):
        a, b, c = self.file("a.mp4"), self.file("b.mp4"), self.file("c.mp4")
        answers = {a: ["again", "again", True]}
        self.mpv.before = lambda p: setattr(self.mpv, "ok", answers[p].pop(0) if answers.get(p) else True)
        self.mpv.gate = threading.Event()
        for p in (a, b, c):
            self.t.token(p)
        self.mpv.gate.set()
        self.assertTrue(until(lambda: all(self.t.token(p) for p in (a, b, c)), 10))
        self.assertEqual(self.mpv.paths(), [a, a, b, c, a], "first again at the front, then at the back")

    def test_a_permanent_failure_is_said_once(self):
        path = self.file("bad.mp4")
        self.mpv.ok = False
        self.settle(self.t, path)
        for _ in range(3):
            self.settle(self.t, path)
        lines = [line for line in self.log if "bad.mp4" in line]
        self.assertEqual(lines, ["thumbnails: no picture of bad.mp4: mpv could not read it"])
        big = self.file("big.png", png_head(9000, 9000))
        self.settle(self.t, big)
        self.assertEqual(len([line for line in self.log if "big.png" in line and "too large" in line]), 1)

    def test_failures_of_an_older_release_are_tried_again(self):
        path = self.file("bad.mp4")
        key = thumbs_mod.key_of(path, os.stat(path))
        os.makedirs(self.folder, exist_ok=True)
        index = os.path.join(self.folder, thumbs_mod.INDEX)
        for body, carried in (({"ready": {}, "failed": {key: path}}, False),
                              ({"ready": {}, "failed": {key: path}, "failed_version": 1}, False),
                              ({"ready": {}, "failed": {key: path}, "failed_version": thumbs_mod.FAILED_VERSION}, True)):
            with open(index, "w") as f:
                json.dump(body, f)
            t = self.make()
            self.assertEqual(key in t._failed, carried, body)
            t.stop()
        self.assertGreaterEqual(thumbs_mod.FAILED_VERSION, 3)

    def test_stop_is_final(self):
        a, b = self.file("a.mp4"), self.file("b.mp4")
        self.made(self.t, a)
        self.assertTrue(self.t.stop())
        thread = self.t._thread
        self.assertIsNone(self.t.token(b))
        self.assertEqual(self.t.token(a) is not None, True, "a picture made is still read")
        time.sleep(0.2)
        self.assertIs(self.t._thread, thread)
        self.assertFalse(thread.is_alive(), "no worker started again")
        self.t.forget(a)
        self.assertFalse(self.t._thread.is_alive())
        self.assertEqual(len(self.mpv.calls), 1)
        self.assertEqual(self.t._queue, [])

    def test_the_server_stops_it_on_the_way_out(self):
        import inspect
        from mctl import server
        src = inspect.getsource(server.main)
        tail = src[src.index("httpd.serve_forever()"):]
        self.assertIn("finally:", tail)
        self.assertIn("api.thumbs.stop()", tail[tail.index("finally:"):], "the shutdown stops the thumbnails")

    def test_the_worker_goes_on_after_a_fault_and_says_it_once(self):
        paths = [self.file("%d.mp4" % i) for i in range(3)]

        def save(force=False):
            raise RuntimeError("index fault")
        self.t._save_maybe = save
        self.addCleanup(vars(self.t).pop, "_save_maybe", None)
        self.addCleanup(vars(self.t).pop, "sweep_now", None)
        for p in paths:
            self.t.token(p)
        self.assertTrue(until(lambda: all(self.t.token(p) for p in paths), 10), "pictures still made")
        self.assertEqual(len([line for line in self.log if "index fault" in line]), 1)
        sweeps = []

        def sweep():
            sweeps.append(1)
            raise RuntimeError("sweep fault")
        self.t.sweep_now = sweep
        for _ in range(2):
            self.clock.now += thumbs_mod.SWEEP_SECONDS + 1
            self.t.forget(paths[0])                     # wakes the worker
            self.assertTrue(until(lambda: len(sweeps) >= 1, 5))
            self.t.token(paths[0])
            self.assertTrue(until(lambda: self.t.token(paths[0]) is not None, 10), "the worker went on")
        self.assertEqual(len([line for line in self.log if "sweep fault" in line]), 1)

    def test_a_busy_that_fails_counts_as_a_transition_and_is_said_once(self):
        state = {"raise": True}

        def busy():
            if state["raise"]:
                raise RuntimeError("no transitions")
            return False
        t = self.make(busy=busy)
        path = self.file("a.mp4")
        t.token(path)
        time.sleep(0.5)
        self.assertEqual(self.mpv.calls, [])
        self.assertEqual(len([line for line in self.log if "no transitions" in line]), 1)
        state["raise"] = False
        self.assertTrue(until(lambda: t.token(path) is not None, 5))

    def test_an_index_that_cannot_be_written_is_said_once_and_again_when_it_is(self):
        os.makedirs(os.path.join(self.folder, thumbs_mod.INDEX))     # a folder where the index goes
        for i in range(3):
            self.settle(self.t, self.file("%d.mp4" % i))
            self.clock.now += thumbs_mod.SAVE_SECONDS + 1
            self.t._save_maybe()
        self.assertEqual(len([line for line in self.log if "could not be written" in line]), 1)
        os.rmdir(os.path.join(self.folder, thumbs_mod.INDEX))
        self.clock.now += thumbs_mod.SAVE_SECONDS + 1
        self.t._save_maybe()                            # (or the worker's own write, whichever is first)
        self.assertTrue(until(lambda: "thumbnails: the index is written again" in self.log, 3))
        with open(os.path.join(self.folder, thumbs_mod.INDEX)) as f:
            self.assertEqual(len(json.load(f)["ready"]), 3)

    def test_retries_of_gone_files_are_forgotten_and_the_table_is_capped(self):
        self.mpv.ok = "timeout"
        path = self.file("p.mp4")
        self.settle(self.t, path)
        self.assertEqual(len(self.t._retry), 1)
        os.unlink(path)
        self.t.sweep_now()
        self.assertEqual(self.t._retry, {})
        old = thumbs_mod.MAX_RETRY
        thumbs_mod.MAX_RETRY = 3
        self.addCleanup(setattr, thumbs_mod, "MAX_RETRY", old)
        for i in range(6):
            self.settle(self.t, self.file("r%d.mp4" % i))
        self.assertEqual(len(self.t._retry), 3)

    def test_switched_off_it_makes_nothing_and_writes_nothing(self):
        t = Thumbs(os.path.join(self.tmp, "off"), run=self.mpv, enabled=False)
        self.addCleanup(t.stop)
        path = self.file("a.mp4")
        self.assertIsNone(t.token(path))
        self.assertIsNone(t.read(path))
        time.sleep(0.1)
        self.assertEqual(self.mpv.calls, [])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "off")))

    def test_the_environment_switch(self):
        self.assertTrue(thumbs_mod.switched_on({}))
        self.assertTrue(thumbs_mod.switched_on({"NXLX_THUMBNAILS": "on"}))
        for word in ("off", "OFF", "0", "no", "false", " off "):
            self.assertFalse(thumbs_mod.switched_on({"NXLX_THUMBNAILS": word}), word)

    def test_a_pi_3_makes_none_unless_its_environment_says_on(self):
        # D179: a Pi 3 opens the new panel, and what making them costs there is not measured; on, it can be measured
        for kind in ("pi3", "pi-other", "arm-other"):
            self.assertFalse(thumbs_mod.made_here(kind, {}), kind)
            self.assertFalse(thumbs_mod.made_here(kind, {"NXLX_THUMBNAILS": "off"}), kind)
            self.assertTrue(thumbs_mod.made_here(kind, {"NXLX_THUMBNAILS": " On "}), kind)
        for kind in ("pi4", "pi5", "x86", "unknown"):
            self.assertTrue(thumbs_mod.made_here(kind, {}), kind)
            self.assertFalse(thumbs_mod.made_here(kind, {"NXLX_THUMBNAILS": "off"}), kind)

    def test_sounds_and_other_files_are_not_asked_for(self):
        for name in ("song.mp3", "notes.txt", "logo.svg"):
            self.assertIsNone(self.t.token(self.file(name)))
        time.sleep(0.1)
        self.assertEqual(self.mpv.calls, [])

    def test_stills_are_sized_first(self):
        big = self.file("big.png", png_head(8000, 6000, 8, 0))      # 48 megapixels, gray
        wide = self.file("wide.png", png_head(6000, 6000))          # 36 megapixels RGB: over the cost
        deep = self.file("deep.png", png_head(3000, 3000, 16, 6))   # 9 megapixels of 16-bit RGBA
        odd = self.file("odd.png", b"not a picture at all")
        gif = self.file("ok.gif", b"GIF89a" + (640).to_bytes(2, "little") + (480).to_bytes(2, "little") + b"\0" * 20)
        bmp = self.file("ok.bmp", b"BM" + b"\0" * 12 + (40).to_bytes(4, "little") + (640).to_bytes(4, "little")
                        + (-480).to_bytes(4, "little", signed=True) + b"\0" * 30)
        jpg = self.file("ok.jpg", fake_jpeg(4000, 3000))
        for p in (big, wide, deep, odd):
            self.assertIsNone(self.settle(self.t, p))
            self.assertIn(thumbs_mod.key_of(p, os.stat(p)), self.t._failed)
        self.assertEqual(self.mpv.calls, [], "mpv never opens a still too large or of unknown size")
        at_budget = (png_head(6532, 4898), png_head(7302, 5476, 8, 0), png_head(5656, 4242, 8, 6), png_head(3266, 2448, 16, 2))
        for i, head in enumerate(at_budget):
            self.assertIsNone(thumbs_mod.still_refusal(thumbs_mod.image_info(head)), i)
        for p in (gif, bmp, jpg, self.file("ok.png", png_head(6000, 4000))):
            self.assertIsNotNone(self.settle(self.t, p), p)
        self.assertEqual(thumbs_mod.image_size(png_head(8000, 6000)), (8000, 6000))
        with open(bmp, "rb") as f:
            self.assertEqual(thumbs_mod.image_size(f.read()), (640, 480))

    def test_a_library_larger_than_the_cache_settles(self):
        t = self.make(max_files=30)
        paths = [self.file("%02d.mp4" % i) for i in range(40)]
        for p in paths:
            t.token(p)
        self.assertTrue(until(t.idle))
        self.assertEqual(len(self.mpv.calls), 30)
        for _ in range(5):                              # the panel lists again and again
            for p in paths:
                t.token(p)
            self.assertTrue(until(t.idle))
            t.sweep_now()
        self.assertEqual(len(self.mpv.calls), 30, "no new mpv once full of pictures of files that exist")
        self.assertEqual(len(self.jpgs()), 30)
        made = [p for p in paths if t.token(p)]
        self.assertEqual(len(made), 30, "and none of them was pushed out")
        self.assertTrue(until(t.idle))                  # (that listing queued the others again)
        os.unlink(made[0])                              # a file that goes: its picture makes room when needed
        t.sweep_now()                                   # (the cache looks for room again)
        for p in paths:
            if os.path.exists(p):
                t.token(p)
        self.assertTrue(until(t.idle))
        self.assertEqual(len(self.mpv.calls), 31)

    def test_one_listing_queues_a_few_and_later_listings_go_on(self):
        paths = [self.file("%03d.mp4" % i) for i in range(thumbs_mod.MAX_QUEUE * 2)]
        self.mpv.gate = threading.Event()
        for p in paths:
            self.t.token(p)
        with self.t._lock:
            waiting = len(self.t._queue) + (1 if self.t._working else 0)
        self.assertLessEqual(waiting, thumbs_mod.MAX_QUEUE + 1)
        self.mpv.gate.set()
        self.assertTrue(until(self.t.idle))
        first = len(self.mpv.calls)
        self.assertLessEqual(first, thumbs_mod.MAX_QUEUE + 1)
        for p in paths:
            self.t.token(p)
        self.assertTrue(until(self.t.idle))
        self.assertEqual(len(self.mpv.calls), len(paths), "the next listing went on with the rest")

    def test_the_index_is_written_now_and_then_and_at_stop(self):
        paths = [self.file("%d.mp4" % i) for i in range(3)]
        for p in paths:
            self.settle(self.t, p)
        index = os.path.join(self.folder, thumbs_mod.INDEX)
        self.assertFalse(os.path.exists(index), "not after each picture")
        self.clock.now += thumbs_mod.SAVE_SECONDS + 1
        self.settle(self.t, self.file("3.mp4"))
        self.assertTrue(until(lambda: os.path.exists(index), 3), "written once it is due")
        self.settle(self.t, self.file("4.mp4"))
        self.t.stop()
        with open(index) as f:
            self.assertEqual(len(json.load(f)["ready"]), 5, "and at stop")
        self.assertEqual([n for n in os.listdir(self.folder) if n.endswith(".tmp")], [])

    def test_a_lost_or_broken_index_keeps_the_pictures(self):
        a, b = self.file("a.mp4"), self.file("b.mp4")
        ka, kb = self.made(self.t, a), self.made(self.t, b)
        self.t.stop()
        index = os.path.join(self.folder, thumbs_mod.INDEX)
        for broken in (b"", b"{not json", b"[]", b'{"ready": 5}'):
            with open(index, "wb") as f:
                f.write(broken)
            again = self.make()
            self.assertEqual(self.jpgs(), sorted([ka + ".jpg", kb + ".jpg"]), broken)
            self.assertEqual(again.token(a), ka, "taken back by its key")
            again.stop()
            self.assertEqual(len(self.mpv.calls), 2, "nothing made again")

    def test_leftovers_of_a_power_cut(self):
        os.makedirs(os.path.join(self.folder, ".work-abc"))
        with open(os.path.join(self.folder, ".index-x.tmp"), "w") as f:
            f.write("{")
        with open(os.path.join(self.folder, "f" * 32 + ".jpg"), "wb") as f:
            f.write(b"old")                              # in no index, and no file of the library has it
        t = self.make()
        names = os.listdir(self.folder)
        self.assertNotIn(".work-abc", names)
        self.assertNotIn(".index-x.tmp", names)
        self.assertIn("f" * 32 + ".jpg", names, "kept: its file may be listed")
        self.clock.now += 100000
        t.sweep_now()
        self.assertIn("f" * 32 + ".jpg", os.listdir(self.folder), "also later, while nothing needs the room")
        t.max_files = 1
        self.made(t, self.file("a.mp4"))
        self.assertNotIn("f" * 32 + ".jpg", os.listdir(self.folder), "it goes first when room is needed")

    def test_token_does_no_disk_work_under_the_lock(self):
        path = self.file("a.mp4")
        old = self.made(self.t, path)
        with open(path, "ab") as f:
            f.write(b"changed")
        seen = []
        self.mpv.gate = threading.Event()               # the worker waits in mpv, so only token() removes files
        self.addCleanup(self.mpv.gate.set)
        real_unlink = os.unlink

        def unlink(p, *a, **k):
            seen.append(self.t._lock.locked())
            return real_unlink(p, *a, **k)
        thumbs_mod.os.unlink = unlink
        try:
            self.t.token(path)
        finally:
            thumbs_mod.os.unlink = real_unlink
        self.assertEqual(seen, [False], "the old picture is removed after the lock is let go")
        self.assertFalse(os.path.exists(os.path.join(self.folder, old + ".jpg")))

    def test_mpv_is_asked_safely(self):
        args = thumbs_mod.mpv_args("mpv", "/m/--start=0 -x.mp4", "/tmp/out")
        self.assertEqual(args[-2:], ["--", "/m/--start=0 -x.mp4"])
        for flag in ("--no-config", "--load-scripts=no", "--ytdl=no", "--hwdec=no", "--frames=1", "--vo=image",
                     "--load-unsafe-playlists=no", "--vd-lavc-threads=1"):
            self.assertIn(flag, args)
        self.assertIn("--start=10%", args)
        self.assertNotIn("--start=10%", thumbs_mod.mpv_args("mpv", "/m/a.png", "/tmp/out"))
        self.assertNotIn("--start=10%", thumbs_mod.mpv_args("mpv", "/m/a.mp4", "/tmp/out", start=False))
        self.assertIn("--vf=lavfi=graph=[%s]:o=[threads=1]" % thumbs_mod.GRAPH, args)
        self.assertIn("setsar=1", thumbs_mod.GRAPH)


class RunTest(unittest.TestCase):
    """The real runner, with a script standing in for mpv: the deadline, the stops, the priority and the limits."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.media = os.path.join(self.tmp, "video")
        os.makedirs(self.media)
        self.clip = os.path.join(self.media, "a.mp4")
        with open(self.clip, "wb") as f:
            f.write(b"clip")
        self.busy = False

    def script(self, body):
        path = os.path.join(self.tmp, "mpv")
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + body)
        os.chmod(path, 0o755)
        return path

    def thumbs(self, mpv):
        t = Thumbs(os.path.join(self.tmp, "thumbs"), mpv_bin=mpv, busy=lambda: self.busy, rest=0,
                   quiet=0.2 if "quiet" not in self._testMethodName else thumbs_mod.QUIET_SECONDS)
        self.addCleanup(t.stop)
        return t

    def pid_gone(self):
        with open(os.path.join(self.tmp, "pid")) as f:
            pid = int(f.read())
        try:
            with open("/proc/%d/stat" % pid) as f:
                return f.read().split()[2] == "Z"
        except OSError:
            return True

    def test_a_job_that_runs_too_long_is_killed(self):
        mpv = self.script("echo $$ > %s/pid\nexec sleep 30\n" % self.tmp)
        t = self.thumbs(mpv)
        started = time.monotonic()
        self.assertEqual(t._run_mpv(thumbs_mod.mpv_args(mpv, "/x.mp4", self.tmp), 0.5), "timeout")
        self.assertLess(time.monotonic() - started, 5)
        self.assertTrue(self.pid_gone(), "the stand-in was killed")

    def test_stop_kills_the_job_and_nothing_is_kept_as_failed(self):
        mpv = self.script("echo $$ > %s/pid\nexec sleep 30\n" % self.tmp)
        t = self.thumbs(mpv)
        t.token(self.clip)
        self.assertTrue(until(lambda: os.path.exists(os.path.join(self.tmp, "pid"))))
        started = time.monotonic()
        self.assertTrue(t.stop())
        self.assertLess(time.monotonic() - started, 5)
        self.assertTrue(self.pid_gone())
        self.assertEqual(t._failed, {})
        self.assertEqual(t._retry, {})
        index = os.path.join(self.tmp, "thumbs", thumbs_mod.INDEX)
        if os.path.exists(index):
            with open(index) as f:
                self.assertEqual(json.load(f)["failed"], {})

    def test_a_transition_stops_the_job_and_it_is_done_again_after(self):
        mpv = self.script("echo x >> %s/runs\necho $$ > %s/pid\nexec sleep 30\n" % (self.tmp, self.tmp))
        t = self.thumbs(mpv)
        t.token(self.clip)
        self.assertTrue(until(lambda: os.path.exists(os.path.join(self.tmp, "pid"))))
        self.busy = True
        self.assertTrue(until(self.pid_gone, 5), "the job was stopped when the transition began")
        time.sleep(0.3)
        with open(os.path.join(self.tmp, "runs")) as f:
            self.assertEqual(len(f.read().split()), 1, "nothing runs during the transition")
        self.busy = False
        def runs():
            with open(os.path.join(self.tmp, "runs")) as f:
                return len(f.read().split())
        self.assertTrue(until(lambda: runs() == 2, 5),
                        "done again once it ended")
        self.assertEqual(t._failed, {})
        self.assertEqual(t._retry, {})

    def test_it_runs_at_the_lowest_priority_first_for_the_oom_killer_with_no_address_ceiling(self):
        mpv = self.script("cut -d' ' -f19 /proc/$$/stat > %s/nice\ncat /proc/$$/oom_score_adj > %s/oom\n"
                          "ulimit -v > %s/mem\n" % (self.tmp, self.tmp, self.tmp))
        t = self.thumbs(mpv)
        self.assertEqual(t._run_mpv(thumbs_mod.mpv_args(mpv, "/x.mp4", self.tmp), 5), "ok")
        for name, want in (("nice", "19"), ("oom", "1000"), ("mem", "unlimited")):
            with open(os.path.join(self.tmp, name)) as f:
                self.assertEqual(f.read().strip(), want, name)
        self.assertFalse(hasattr(thumbs_mod, "MPV_MEMORY"))

    def test_a_busy_that_fails_while_mpv_runs_kills_it(self):
        mpv = self.script("echo $$ > %s/pid\nexec sleep 30\n" % self.tmp)
        state = {"raise": False}

        def busy():
            if state["raise"]:
                raise RuntimeError("no transitions")
            return False
        t = Thumbs(os.path.join(self.tmp, "thumbs"), mpv_bin=mpv, busy=busy, rest=0, quiet=0.2)
        self.addCleanup(t.stop)
        t.token(self.clip)
        self.assertTrue(until(lambda: os.path.exists(os.path.join(self.tmp, "pid"))))
        state["raise"] = True
        self.assertTrue(until(self.pid_gone, 5), "killed and reaped")
        self.assertTrue(until(lambda: t._child is None, 5))
        self.assertEqual(t._failed, {})

    def test_a_transition_every_1_3_seconds_starts_few_jobs_and_the_rest_come_when_quiet(self):
        """Real quiet time (QUIET_SECONDS): a few starts at most while transitions keep coming, every file once
        they stop."""
        jpeg = os.path.join(self.tmp, "one.jpg")
        with open(jpeg, "wb") as f:
            f.write(fake_jpeg())
        mpv = self.script('echo x >> %s/runs\nsleep 0.5\nfor a in "$@"; do case "$a" in --vo-image-outdir=*) '
                          'cp %s "${a#--vo-image-outdir=}/00000001.jpg";; esac; done\n' % (self.tmp, jpeg))
        clips = []
        for i in range(3):
            clip = os.path.join(self.media, "c%d.mp4" % i)
            with open(clip, "wb") as f:
                f.write(b"clip %d" % i)
            clips.append(clip)
        t = self.thumbs(mpv)
        stop = threading.Event()

        def transitions():
            while not stop.is_set():
                self.busy = True
                time.sleep(0.4)
                self.busy = False
                if stop.wait(0.9):
                    return
        runner = threading.Thread(target=transitions, daemon=True)
        runner.start()
        self.addCleanup(stop.set)
        time.sleep(0.05)
        for c in clips:
            t.token(c)
        time.sleep(8)
        stop.set()
        runner.join(5)
        self.busy = False

        def runs():
            try:
                with open(os.path.join(self.tmp, "runs")) as f:
                    return len(f.read().split())
            except FileNotFoundError:
                return 0
        self.assertLessEqual(runs(), 2, "a few starts at most while transitions keep coming")
        self.assertTrue(until(lambda: all(t.token(c) for c in clips), thumbs_mod.QUIET_SECONDS + 20),
                        "every file once it is quiet")

    def test_mpvs_own_error_and_a_signal(self):
        t = self.thumbs(self.script("exit 3\n"))
        self.assertEqual(t._run_mpv(thumbs_mod.mpv_args(t.mpv_bin, "/x.mp4", self.tmp), 5), "failed")
        t = self.thumbs(self.script("kill -9 $$\n"))
        self.assertEqual(t._run_mpv(thumbs_mod.mpv_args(t.mpv_bin, "/x.mp4", self.tmp), 5), "timeout",
                         "killed by a signal (as by the OOM killer): passing")


def mpv_can_encode():
    return shutil.which("mpv") is not None


_NODE_SETUP = thumbs_mod._child_setup


def _setup_without_idle():
    """The child's set-up of a node without SCHED_IDLE: on a busy shared test machine an idle-class process may wait
    a long time for a processor, which says nothing about the cache."""
    real = os.sched_setscheduler if hasattr(os, "sched_setscheduler") else None
    if real is not None:
        os.sched_setscheduler = lambda *a: None
    try:
        _NODE_SETUP()
    finally:
        if real is not None:
            os.sched_setscheduler = real


@unittest.skipUnless(mpv_can_encode(), "mpv is not installed here: the tests with the real mpv did not run")
class RealMpvTest(unittest.TestCase):
    """Real thumbnails from generated media, made by the real mpv with the node's arguments. SCHED_IDLE is left out
    and the job's deadline is longer, so a busy test machine does not fail them."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        for name, value in (("_child_setup", _setup_without_idle), ("JOB_SECONDS", 120.0)):
            self.addCleanup(setattr, thumbs_mod, name, getattr(thumbs_mod, name))
            setattr(thumbs_mod, name, value)

    def gen(self, name, src, extra):
        path = os.path.join(self.tmp, name)
        subprocess.run(["mpv", "--no-config", "--really-quiet", "--no-terminal", "av://lavfi:" + src] + extra,
                       capture_output=True, timeout=120, cwd=self.tmp)
        return path

    def test_a_clip_and_a_still(self):
        clip = self.gen("clip.mkv", "testsrc=size=640x360:rate=25", ["--length=2", "--o=" + os.path.join(self.tmp, "clip.mkv")])
        stills = os.path.join(self.tmp, "stills")
        subprocess.run(["mpv", "--no-config", "--really-quiet", "--no-terminal", "av://lavfi:testsrc=size=400x800:rate=1", "--frames=1",
                        "--vo=image", "--vo-image-format=png", "--vo-image-outdir=" + stills], capture_output=True, timeout=60)
        if not os.path.isfile(clip) or not os.path.isdir(stills) or not os.listdir(stills):
            self.skipTest("this mpv cannot write test media (no encoder for mkv or png): the real clip and still did not run")
        still = os.path.join(self.tmp, "tall.png")
        os.replace(os.path.join(stills, sorted(os.listdir(stills))[0]), still)
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        for path, want in ((clip, (320, 180)), (still, (160, 320))):
            self.assertIsNone(t.token(path))
            self.assertTrue(until(lambda: t.token(path) is not None, 120), "mpv made a thumbnail of %s" % os.path.basename(path))
            data, _key = t.read(path)
            self.assertEqual(thumbs_mod.jpeg_size(data), want)
            self.assertLess(len(data), 60 * 1024)

    def pinned(self, cpus):
        """An mpv held to `cpus` processors with taskset, when the machine has them; else the plain mpv."""
        if shutil.which("taskset") is None or len(os.sched_getaffinity(0)) < cpus:
            return "mpv", "all %d processors" % len(os.sched_getaffinity(0))
        wrapper = os.path.join(self.tmp, "mpv%d" % cpus)
        with open(wrapper, "w") as f:
            f.write('#!/bin/sh\nexec taskset -c 0-%d mpv "$@"\n' % (cpus - 1))
        os.chmod(wrapper, 0o755)
        return wrapper, "%d processors" % cpus

    def test_a_4k_clip_on_any_number_of_processors(self):
        clip = self.gen("uhd.mkv", "testsrc2=size=3840x2160:rate=30", ["--length=1", "--o=" + os.path.join(self.tmp, "uhd.mkv")])
        if not os.path.isfile(clip):
            self.skipTest("this mpv cannot write a 4K mkv: the real 4K clip did not run")
        for cpus in (2, 4):
            mpv, said = self.pinned(cpus)
            t = Thumbs(os.path.join(self.tmp, "thumbs%d" % cpus), mpv_bin=mpv, rest=0)
            self.addCleanup(t.stop)
            t.token(clip)
            self.assertTrue(until(lambda: t.token(clip) is not None, 120), "a 4K clip on %s" % said)
            self.assertEqual(thumbs_mod.jpeg_size(t.read(clip)[0]), (320, 180))

    def test_a_still_at_the_budget_gives_a_picture(self):
        """RGB at the budget: 6532 x 4898, 32 megapixels; on 4 processors when the machine has them."""
        stills = os.path.join(self.tmp, "big")
        subprocess.run(["mpv", "--no-config", "--really-quiet", "--no-terminal", "av://lavfi:testsrc2=size=6532x4898:rate=1",
                        "--frames=1", "--vo=image", "--vo-image-format=png", "--vo-image-outdir=" + stills],
                       capture_output=True, timeout=120)
        if not os.path.isdir(stills) or not os.listdir(stills):
            self.skipTest("this mpv cannot write a png: the real still at the budget did not run")
        still = os.path.join(self.tmp, "big.png")
        os.replace(os.path.join(stills, sorted(os.listdir(stills))[0]), still)
        with open(still, "rb") as f:
            info = thumbs_mod.image_info(f.read(thumbs_mod.STILL_HEADER))
        self.assertIsNone(thumbs_mod.still_refusal(info), info)
        mpv, said = self.pinned(4)
        t = Thumbs(os.path.join(self.tmp, "thumbs"), mpv_bin=mpv, rest=0)
        self.addCleanup(t.stop)
        t.token(still)
        self.assertTrue(until(lambda: t.token(still) is not None, 120), "a still at the budget on %s" % said)
        self.assertEqual(thumbs_mod.jpeg_size(t.read(still)[0]), (320, 240))

    def test_odd_sizes_anamorphic_interlaced_10_bit_and_long_clips(self):
        """The image output writes a frame at its display size: an anamorphic clip (720 x 480 shown 16:9, 1440 x 1080
        HDV) once came out wider than THUMB_SIDE and got no picture. Each gives one within the side, at its shape."""
        cases = (("ana.mp4", "testsrc=size=720x480:rate=25,setsar=32/27", [], (320, 180)),
                 ("tallana.mkv", "testsrc=size=480x720:rate=25,setsar=27/32", [], (180, 320)),
                 ("hdv.mkv", "testsrc=size=1440x1080:rate=25,setsar=4/3", [], (320, 180)),
                 ("scope.mp4", "testsrc=size=1920x800:rate=25", [], (320, 133)),
                 ("nosar.mkv", "testsrc=size=720x480:rate=25,setsar=0", [], (320, 213)),
                 ("tff.mkv", "testsrc=size=720x576:rate=25,setfield=tff", ["--ovcopts=flags=+ilme+ildct"], (320, 256)),
                 ("ten.mkv", "testsrc=size=640x360:rate=25,format=yuv420p10le", [], (320, 180)))
        made = []
        for name, src, extra, want in cases:
            path = self.gen(name, src, ["--length=2", "--o=" + os.path.join(self.tmp, name)] + extra)
            if os.path.isfile(path):
                made.append((path, want))
        long_clip = self.gen("long.mp4", "testsrc=size=64x36:rate=1", ["--length=5400", "--o=" + os.path.join(self.tmp, "long.mp4")])
        if os.path.isfile(long_clip):
            made.append((long_clip, (320, 180)))                # 90 minutes: the seek to 9 minutes in
        if len(made) < 4:
            self.skipTest("this mpv cannot write test media: the odd clips did not run")
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        for path, want in made:
            t.token(path)
            self.assertTrue(until(t.idle, 120))
            self.assertIsNotNone(t.token(path), "a picture of %s" % os.path.basename(path))
            size = thumbs_mod.jpeg_size(t.read(path)[0])
            self.assertLessEqual(abs(size[0] - want[0]) + abs(size[1] - want[1]), 2, (os.path.basename(path), size))

    def test_a_clip_whose_tenth_is_past_its_end_is_made_from_its_start(self):
        """A run at 10% that ends with mpv's error and no picture (here forced with a start past the end) is made
        from the start."""
        clip = self.gen("short.mkv", "testsrc=size=640x360:rate=25", ["--length=2", "--o=" + os.path.join(self.tmp, "short.mkv")])
        if not os.path.isfile(clip):
            self.skipTest("this mpv cannot write test media")
        real = thumbs_mod.mpv_args
        self.addCleanup(setattr, thumbs_mod, "mpv_args", real)
        thumbs_mod.mpv_args = lambda *a, **k: [x.replace("--start=10%", "--start=200%") for x in real(*a, **k)]
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        t.token(clip)
        self.assertTrue(until(lambda: t.token(clip) is not None, 120))
        self.assertEqual(thumbs_mod.jpeg_size(t.read(clip)[0]), (320, 180))

    def test_a_damaged_file_gives_none_and_is_not_tried_again(self):
        bad = os.path.join(self.tmp, "broken.mp4")
        with open(bad, "wb") as f:
            f.write(os.urandom(4096))
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        self.assertIsNone(t.token(bad))
        self.assertTrue(until(t.idle, 120))
        self.assertIsNone(t.token(bad))
        self.assertIn(thumbs_mod.key_of(bad, os.stat(bad)), t._failed)


class RouteTest(ServerBase):
    """GET /api/media/thumb: who may have it, which files, and the headers."""

    def setUp(self):
        super().setUp()
        self.mpv = FakeMpv()
        self.api.thumbs = Thumbs(os.path.join(self.tmp, "thumbs"), run=self.mpv, rest=0)
        self.addCleanup(self.api.thumbs.stop)
        self.full = self.pair()[0]
        with open(os.path.join(self.media, "a.mp4"), "wb") as f:
            f.write(b"clip")
        with open(os.path.join(self.media, "s.png"), "wb") as f:
            f.write(png_head())
        with open(os.path.join(self.media, "song.mp3"), "wb") as f:
            f.write(b"sound")

    def guest(self):
        st, body, _ = self.call("POST", "/api/devices/invite", {"name": "g", "role": "view"}, token=self.full)
        self.assertEqual(st, 200, body)
        return body["token"]

    def ready(self, name):
        self.api.thumb_token(name)
        self.assertTrue(until(self.api.thumbs.idle))
        key = self.api.thumb_token(name)
        self.assertIsNotNone(key)
        return key

    def test_a_guest_gets_it_and_the_headers_keep_it(self):
        guest = self.guest()
        st, body, _ = self.call("GET", "/api/media/thumb?name=a.mp4", token=guest)
        self.assertEqual(st, 404)                       # not made yet; asked for
        key = self.ready("a.mp4")
        st, body, r = self.call("GET", "/api/media/thumb?name=a.mp4&v=" + key, token=guest)
        self.assertEqual((st, body), (200, fake_jpeg()))
        self.assertEqual(r.getheader("Content-Type"), "image/jpeg")
        self.assertEqual(r.getheader("Cache-Control"), "private, max-age=31536000, immutable")
        self.assertEqual(r.getheader("ETag"), '"%s"' % key)
        self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")
        st, _b, r = self.call("GET", "/api/media/thumb?name=a.mp4&v=old", token=guest)
        self.assertEqual((st, r.getheader("Cache-Control")), (200, "private, no-cache"))
        st, _b, r = self.call("GET", "/api/media/thumb?name=a.mp4", token=guest, headers={"If-None-Match": '"%s"' % key})
        self.assertEqual(st, 304)

    def test_a_list_says_when_no_picture_comes_soon(self):
        self.mpv.ok = False                                   # mpv cannot read it: no picture for good
        self.api.thumb_token("a.mp4")
        self.assertTrue(until(self.api.thumbs.idle))
        st, body, _ = self.call("GET", "/api/media", token=self.full)
        self.assertEqual(st, 200, body)
        rows = {d["name"]: d for d in body["details"]}
        self.assertIs(rows["a.mp4"].get("thumb_failed"), True, rows["a.mp4"])
        self.assertNotIn("thumb", rows["a.mp4"])
        self.assertNotIn("thumb_failed", rows["song.mp3"], "a sound has no picture to fail")
        self.mpv.ok = True
        self.assertNotIn("thumb_failed", rows.get("s.png", {}), "one that is made or waiting says nothing")

    def test_an_upload_asks_for_its_picture_at_the_front(self):
        self.mpv.gate = threading.Event()
        self.addCleanup(self.mpv.gate.set)
        for n in ("a.mp4", "s.png"):
            self.api.thumb_token(n)
        self.assertTrue(until(lambda: len(self.mpv.calls) == 1, 5))
        st, body, _ = self.call("POST", "/api/media/upload?name=new.mp4", raw=b"clip bytes", token=self.full,
                                headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(st, 200, body)
        up = body["uploaded"]
        self.assertEqual(up["thumb"], "making")               # clips are made during playback, between transitions
        self.assertNotIn("thumb_when", up)
        with self.api.thumbs._lock:
            self.assertEqual(os.path.basename(self.api.thumbs._queue[0][0]), up["name"])
        self.mpv.gate.set()
        self.assertTrue(until(lambda: self.api.thumb_token(up["name"]) is not None, 10))
        st, body, _ = self.call("POST", "/api/media/upload?name=song2.mp3", raw=b"sound", token=self.full,
                                headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(st, 200, body)
        self.assertNotIn("thumb", body["uploaded"], "a sound has no picture")

    def test_nobody_unpaired(self):
        self.ready("a.mp4")
        self.assertEqual(self.call("GET", "/api/media/thumb?name=a.mp4")[0], 401)

    def test_only_clips_and_stills_of_the_library(self):
        outside = os.path.join(self.tmp, "secret.mp4")          # ServerBase's file beside the media folder, and link.mp4 to it
        for name in ("../secret.mp4", "link.mp4", "/etc/passwd", "..%2Fsecret.mp4", "video/../secret.mp4", "notes.txt",
                     "song.mp3", "nothere.mp4", "", "loops/../../secret.mp4", "a.mp4%00.png"):
            st, body, _ = self.call("GET", "/api/media/thumb?name=" + name, token=self.full)
            self.assertIn(st, (400, 404), name)
        self.assertTrue(until(self.api.thumbs.idle))
        self.assertNotIn(os.path.realpath(outside), self.mpv.paths())
        for p in self.mpv.paths():
            self.assertEqual(os.path.dirname(p), os.path.realpath(self.media))

    def test_the_lists_carry_the_key_and_a_delete_takes_it_away(self):
        key = self.ready("a.mp4")
        st, media, _ = self.call("GET", "/api/media", token=self.full)
        rows = {d["name"]: d for d in media["details"]}
        self.assertEqual(rows["a.mp4"]["thumb"], key)
        self.assertNotIn("thumb", rows["song.mp3"])
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 0, "label": "", "file": "a.mp4", "ending": "loop"}, token=self.full)[0], 200)
        st, pads, _ = self.call("GET", "/api/pads", token=self.guest())
        self.assertEqual(pads["thumbs"].get("a.mp4"), key)
        st, _b, _ = self.call("POST", "/api/media/delete", {"name": "a.mp4"}, token=self.full)
        self.assertEqual(st, 200)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "thumbs", key + ".jpg")))
        self.assertEqual(self.call("GET", "/api/media/thumb?name=a.mp4", token=self.full)[0], 404)

    def test_a_rename_takes_the_old_one_away(self):
        key = self.ready("s.png")
        st, _b, _ = self.call("POST", "/api/media/rename", {"name": "s.png", "new": "t.png"}, token=self.full)
        self.assertEqual(st, 200)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "thumbs", key + ".jpg")))

    def test_a_node_without_thumbnails_says_so(self):
        for off in (None, Thumbs(os.path.join(self.tmp, "off"), run=self.mpv, enabled=False)):
            self.api.thumbs = off
            st, body, _ = self.call("GET", "/api/media/thumb?name=a.mp4", token=self.full)
            self.assertEqual((st, body.get("error")), (404, "this node makes no thumbnails"))
            st, pads, _ = self.call("GET", "/api/pads", token=self.full)
            self.assertNotIn("thumbs", pads)


if __name__ == "__main__":
    unittest.main()
