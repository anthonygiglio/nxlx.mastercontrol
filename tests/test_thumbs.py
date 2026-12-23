# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The thumbnails of clips and stills (D166, mctl/thumbs.py) and GET /api/media/thumb.

Most tests give the cache a stand-in for mpv that writes a small JPEG, so they judge the cache, the queue and the
route. ReadMpvTest makes real thumbnails with the real mpv from generated media, when mpv is there."""
import os
import shutil
import subprocess
import tempfile
import threading
import time
import unittest

from mctl import thumbs as thumbs_mod
from mctl.thumbs import Thumbs
from tests.test_server import ServerBase


def fake_jpeg(width=320, height=180):
    """A JPEG's header with a frame of this size: enough for the checks, which decode nothing."""
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01"
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00" + sof + b"\xff\xd9"


def until(test, seconds=10.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if test():
            return True
        time.sleep(0.02)
    return test()


class FakeMpv:
    """Stands in for one run of mpv: writes `out` (or nothing) into the output folder and answers `ok`."""

    def __init__(self):
        self.calls = []
        self.ok = True
        self.out = fake_jpeg()
        self.gate = None             # an Event the run waits on, to hold the worker in the middle of a job
        self.lock = threading.Lock()

    def __call__(self, args, timeout):
        with self.lock:
            self.calls.append(args)
        if self.gate is not None:
            self.gate.wait(10)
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
        self.t = self.make()

    def make(self, **kw):
        t = Thumbs(self.folder, run=self.mpv, busy=lambda: self.busy, rest=0, **kw)
        self.addCleanup(t.stop)
        return t

    def file(self, name, data=b"x" * 100):
        path = os.path.join(self.media, name)
        with open(path, "wb") as f:
            f.write(data)
        return os.path.realpath(path)

    def made(self, t, path):
        self.assertIsNone(t.token(path))
        self.assertTrue(until(t.idle), "the worker should finish")
        key = t.token(path)
        self.assertIsNotNone(key)
        return key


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
        self.assertEqual(sorted(n for n in os.listdir(self.folder) if n.endswith(".jpg")), [new + ".jpg"])

    def test_forget_removes_it_and_the_sweep_finds_one_deleted_elsewhere(self):
        a, b = self.file("a.mp4"), self.file("b.png")
        ka, kb = self.made(self.t, a), self.made(self.t, b)
        os.unlink(a)
        self.t.forget(a)
        self.assertFalse(os.path.exists(os.path.join(self.folder, ka + ".jpg")))
        os.unlink(b)                                    # deleted on a computer, not from the panel
        with self.t._lock:
            self.t.sweep_now()
        self.assertFalse(os.path.exists(os.path.join(self.folder, kb + ".jpg")))

    def test_a_drive_that_is_out_keeps_its_thumbnails(self):
        drive = os.path.join(self.tmp, "drive", "loops")
        os.makedirs(drive)
        path = os.path.join(drive, "a.mp4")
        with open(path, "wb") as f:
            f.write(b"z" * 10)
        key = self.made(self.t, path)
        shutil.rmtree(os.path.join(self.tmp, "drive"))      # the folder is gone with the drive
        with self.t._lock:
            self.t.sweep_now()
        self.assertTrue(os.path.exists(os.path.join(self.folder, key + ".jpg")))

    def test_a_failure_is_not_tried_again_until_the_file_changes(self):
        path = self.file("bad.mp4")
        self.mpv.ok = False
        self.assertIsNone(self.t.token(path))
        self.assertTrue(until(self.t.idle))
        for _ in range(5):
            self.assertIsNone(self.t.token(path))
        time.sleep(0.1)
        self.assertEqual(len(self.mpv.calls), 1)
        self.t.stop()
        again = self.make()
        self.assertIsNone(again.token(path))
        time.sleep(0.1)
        self.assertEqual(len(self.mpv.calls), 1, "nor after a restart")
        self.mpv.ok = True
        with open(path, "ab") as f:
            f.write(b"more")
        self.assertIsNone(again.token(path))
        self.assertTrue(until(again.idle))
        self.assertIsNotNone(again.token(path))
        self.assertEqual(len(self.mpv.calls), 2)

    def test_what_mpv_wrote_is_checked(self):
        cases = [(b"not a jpeg", "not a JPEG"), (fake_jpeg(640, 360), "too wide"), (fake_jpeg(200, 400), "too tall"),
                 (fake_jpeg() + b"\0" * thumbs_mod.THUMB_MAX_BYTES, "too big"), (None, "nothing written")]
        for i, (out, why) in enumerate(cases):
            self.mpv.out = out
            path = self.file("c%d.mp4" % i)
            self.assertIsNone(self.t.token(path))
            self.assertTrue(until(self.t.idle))
            self.assertIsNone(self.t.token(path), why)
        self.assertEqual([n for n in os.listdir(self.folder) if n.endswith(".jpg")], [])

    def test_nothing_is_made_while_a_transition_runs(self):
        path = self.file("a.mp4")
        self.busy = True
        self.t.token(path)
        time.sleep(0.3)
        self.assertEqual(self.mpv.calls, [])
        self.busy = False
        self.assertTrue(until(lambda: self.t.token(path) is not None, 5))

    def test_switched_off_it_makes_nothing_and_writes_nothing(self):
        t = self.make(enabled=False)
        path = self.file("a.mp4")
        self.assertIsNone(t.token(path))
        self.assertIsNone(t.read(path))
        time.sleep(0.1)
        self.assertEqual(self.mpv.calls, [])
        self.assertFalse(os.path.exists(self.folder))

    def test_sounds_and_other_files_are_not_asked_for(self):
        for name in ("song.mp3", "notes.txt", "logo.svg"):
            self.assertIsNone(self.t.token(self.file(name)))
        time.sleep(0.1)
        self.assertEqual(self.mpv.calls, [])

    def test_the_folder_is_bounded_oldest_first(self):
        t = self.make(max_files=3)
        paths = [self.file("%d.mp4" % i) for i in range(5)]
        keys = []
        for p in paths:
            keys.append(self.made(t, p))
            time.sleep(0.01)
        on_disk = sorted(n[:-4] for n in os.listdir(self.folder) if n.endswith(".jpg"))
        self.assertEqual(on_disk, sorted(keys[2:]))
        self.assertIsNone(t.token(paths[0]), "a thumbnail that went is made again when asked for")

    def test_leftovers_of_a_power_cut_are_removed(self):
        os.makedirs(os.path.join(self.folder, ".work-abc"))
        with open(os.path.join(self.folder, "0" * 32 + ".jpg"), "wb") as f:
            f.write(b"old")                              # in no index
        t = self.make()
        t.token(self.file("a.mp4"))
        self.assertTrue(until(t.idle))
        names = os.listdir(self.folder)
        self.assertNotIn(".work-abc", names)
        self.assertNotIn("0" * 32 + ".jpg", names)

    def test_mpv_is_asked_safely(self):
        args = thumbs_mod.mpv_args("mpv", "/m/--start=0 -x.mp4", "/tmp/out")
        self.assertEqual(args[-2:], ["--", "/m/--start=0 -x.mp4"])
        for flag in ("--no-config", "--load-scripts=no", "--ytdl=no", "--hwdec=no", "--frames=1", "--vo=image",
                     "--load-unsafe-playlists=no", "--vd-lavc-threads=1"):
            self.assertIn(flag, args)
        self.assertIn("--start=10%", args)
        self.assertNotIn("--start=10%", thumbs_mod.mpv_args("mpv", "/m/a.png", "/tmp/out"))


class RunTest(unittest.TestCase):
    """The real runner, with a script standing in for mpv: the deadline and the priority."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def script(self, body):
        path = os.path.join(self.tmp, "mpv")
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + body)
        os.chmod(path, 0o755)
        return path

    def test_a_job_that_runs_too_long_is_killed(self):
        mpv = self.script("echo $$ > %s/pid\nexec sleep 30\n" % self.tmp)
        t = Thumbs(os.path.join(self.tmp, "thumbs"), mpv_bin=mpv)
        self.addCleanup(t.stop)
        started = time.monotonic()
        self.assertFalse(t._run_mpv(thumbs_mod.mpv_args(mpv, "/x.mp4", self.tmp), 0.5))
        self.assertLess(time.monotonic() - started, 5)
        with open(os.path.join(self.tmp, "pid")) as f:
            pid = int(f.read())
        self.assertFalse(os.path.exists("/proc/%d" % pid) and open("/proc/%d/stat" % pid).read().split()[2] != "Z",
                         "the stand-in was killed")

    def test_it_runs_at_the_lowest_priority(self):
        mpv = self.script("cut -d' ' -f19 /proc/$$/stat > %s/nice\n" % self.tmp)
        t = Thumbs(os.path.join(self.tmp, "thumbs"), mpv_bin=mpv)
        self.addCleanup(t.stop)
        t._run_mpv(thumbs_mod.mpv_args(mpv, "/x.mp4", self.tmp), 5)
        with open(os.path.join(self.tmp, "nice")) as f:
            self.assertEqual(f.read().strip(), "19")


def mpv_can_encode():
    return shutil.which("mpv") is not None


@unittest.skipUnless(mpv_can_encode(), "needs mpv")
class RealMpvTest(unittest.TestCase):
    """Real thumbnails from generated media, made by the real mpv as on a node."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def gen(self, name, src, extra):
        path = os.path.join(self.tmp, name)
        subprocess.run(["mpv", "--no-config", "--really-quiet", "--no-terminal", "av://lavfi:" + src] + extra,
                       capture_output=True, timeout=60, cwd=self.tmp)
        return path

    def test_a_clip_and_a_still(self):
        clip = self.gen("clip.mkv", "testsrc=size=640x360:rate=25", ["--length=2", "--o=" + os.path.join(self.tmp, "clip.mkv")])
        stills = os.path.join(self.tmp, "stills")
        subprocess.run(["mpv", "--no-config", "--really-quiet", "--no-terminal", "av://lavfi:testsrc=size=400x800:rate=1", "--frames=1",
                        "--vo=image", "--vo-image-format=png", "--vo-image-outdir=" + stills], capture_output=True, timeout=60)
        if not os.path.isfile(clip) or not os.path.isdir(stills) or not os.listdir(stills):
            self.skipTest("this mpv cannot make test media")
        still = os.path.join(self.tmp, "tall.png")
        os.replace(os.path.join(stills, sorted(os.listdir(stills))[0]), still)
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        for path, want in ((clip, (320, 180)), (still, (160, 320))):
            started = time.monotonic()
            self.assertIsNone(t.token(path))
            self.assertTrue(until(lambda: t.token(path) is not None, 30), "mpv made a thumbnail of %s" % os.path.basename(path))
            data, _key = t.read(path)
            self.assertEqual(thumbs_mod.jpeg_size(data), want)
            self.assertLess(len(data), 60 * 1024)
            self.assertLess(time.monotonic() - started, 20)

    def test_a_damaged_file_gives_none_and_is_not_tried_again(self):
        bad = os.path.join(self.tmp, "broken.mp4")
        with open(bad, "wb") as f:
            f.write(os.urandom(4096))
        t = Thumbs(os.path.join(self.tmp, "thumbs"), rest=0)
        self.addCleanup(t.stop)
        self.assertIsNone(t.token(bad))
        self.assertTrue(until(t.idle, 30))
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
            f.write(b"still")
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
        self.api.thumbs = None
        st, body, _ = self.call("GET", "/api/media/thumb?name=a.mp4", token=self.full)
        self.assertEqual(st, 404)
        st, pads, _ = self.call("GET", "/api/pads", token=self.full)
        self.assertNotIn("thumbs", pads)


if __name__ == "__main__":
    unittest.main()
