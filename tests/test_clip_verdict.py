# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The look at a clip after its upload (D180): the answer says whether it will play well on this node, from the probe
and its advice, only after the file is stored and named; a file mpv cannot read is kept and said plainly; a look that
cannot be done now answers "pending" within about two seconds; stills and sounds get no verdict; a USB import says the
same in its progress answer. The look itself (probe.probe_low) is bounded and leaves no mpv behind."""
import io
import os
import shutil
import tempfile
import threading
import time
import unittest
from unittest import mock

from mctl import clipcheck, probe
from tests.test_server import MediaBase
import tests        # the run's own temp folder and the locks' checker (tests/__init__.py)

FULL_HD = {"codec": "h264", "width": 1920, "height": 1080, "fps": 30.0, "duration": 12.0, "audio": "aac", "container": "mov,mp4"}
PRORES = dict(FULL_HD, codec="prores", fps=25.0)
FILM = dict(FULL_HD, width=1280, height=720, fps=24.0)


def fake_mpv(folder, script):
    """An "mpv" that runs `script` (sh); $M is the mark of this run's answer line, as mpv was told it."""
    path = os.path.join(folder, "mpv")
    with open(path, "w") as f:
        f.write('#!/bin/sh\nfor a in "$@"; do case "$a" in --term-playing-msg=*) M="${a#--term-playing-msg=}"; M="${M%%|*}";; esac; done\n'
                + script + "\n")
    os.chmod(path, 0o755)
    return path


class Looks:
    """A stand-in for probe.probe_low: answers by the file's name, and writes down what it saw when it was asked."""

    def __init__(self, answers):
        self.answers, self.seen, self.gate = answers, [], None

    def __call__(self, path, stop):
        folder = os.path.dirname(path)
        self.seen.append({"path": path, "there": os.path.isfile(path), "temp": [n for n in os.listdir(folder) if n.startswith(".upload-")]})
        if self.gate is not None:
            self.gate.wait(10)
        got = self.answers[os.path.basename(path)]
        if isinstance(got, Exception):
            raise got
        return dict(got)


class UploadVerdictTest(MediaBase):
    def setUp(self):
        super().setUp()
        self.looks = Looks({"fine.mp4": FULL_HD, "heavy.mov": PRORES, "film.mp4": FILM,
                            "broken.mkv": probe.ProbeError("the player could not open this file"),
                            "slow.mp4": FULL_HD, "busy.mp4": FULL_HD})
        self.api.clipcheck = clipcheck.ClipCheck(run=self.looks, wait=2.0, quiet=0.0)
        self.addCleanup(self.api.clipcheck.stop)
        self.token, _ = self.pair()

    def put(self, name, data=b"0123456789"):
        return self.api.upload(name, len(data), io.BytesIO(data).read)

    def test_a_fine_clip_says_so_with_what_is_in_it(self):
        st, body, _ = self.upload("fine.mp4", b"0123456789", self.token)
        self.assertEqual(st, 200, body)
        self.assertEqual((body["name"], body["size"]), ("fine.mp4", 10), "the keys the classic panel reads are as before")
        self.assertEqual(body["uploaded"], {"name": "fine.mp4", "size": 10, "kind": "clip", "verdict": "fine", "notes": [],
                                            "info": {"codec": "h264", "width": 1920, "height": 1080, "fps": 30.0, "duration": 12.0}})

    def test_a_heavy_clip_says_it_in_the_advice_own_words(self):
        up = self.put("heavy.mov")["uploaded"]
        self.assertEqual(up["verdict"], "heavy")
        self.assertEqual(up["notes"], probe.advice(PRORES, "x86"))
        self.assertIn("far too heavy", up["notes"][0])
        self.assertTrue(os.path.isfile(os.path.join(self.media, "heavy.mov")), "a heavy clip is stored")

    def test_h264_above_1080p_is_heavy_on_a_pi_4_and_fine_on_a_desktop(self):
        self.looks.answers["big.mp4"] = dict(FULL_HD, width=3840, height=2160)
        self.api.board = dict(self.api.board, kind="pi4")
        up = self.put("big.mp4")["uploaded"]
        self.assertEqual((up["verdict"], len(up["notes"])), ("heavy", 1), up)
        self.assertIn("very likely stutter", up["notes"][0])
        self.api.board = dict(self.api.board, kind="x86")
        self.looks.answers["big2.mp4"] = self.looks.answers["big.mp4"]
        self.assertEqual(self.put("big2.mp4")["uploaded"]["verdict"], "fine")

    def test_an_odd_frame_rate_on_the_screen_rate_is_a_note(self):
        with mock.patch.object(self.api, "_output_hz", return_value=60.0):
            up = self.put("film.mp4")["uploaded"]
        self.assertEqual(up["verdict"], "note")
        self.assertEqual(up["notes"], probe.pacing_advice(24.0, 60.0))
        self.assertIn("judders", up["notes"][0])
        self.looks.answers["film2.mp4"] = FILM
        with mock.patch.object(self.api, "_output_hz", return_value=None):      # no screen rate known: no pacing line
            self.assertEqual(self.put("film2.mp4")["uploaded"]["verdict"], "fine")

    def test_a_file_mpv_cannot_read_is_stored_and_said_plainly(self):
        st, body, _ = self.upload("broken.mkv", b"not a clip", self.token)
        self.assertEqual(st, 200, body)
        self.assertEqual(body["uploaded"], {"name": "broken.mkv", "size": 10, "kind": "clip", "verdict": "unreadable", "notes": []})
        with open(os.path.join(self.media, "broken.mkv"), "rb") as f:
            self.assertEqual(f.read(), b"not a clip", "the file is kept as it came")

    def test_a_look_that_takes_long_answers_pending_in_about_two_seconds_and_goes_on(self):
        self.looks.gate = threading.Event()
        started = time.monotonic()
        st, body, _ = self.upload("slow.mp4", b"0123456789", self.token)
        took = time.monotonic() - started
        self.assertEqual(st, 200, body)
        self.assertEqual(body["uploaded"]["verdict"], "pending")
        self.assertEqual(body["uploaded"]["notes"], [])
        self.assertLess(took, 3.5, "the answer waits about two seconds at most")
        self.assertGreaterEqual(took, 1.5)
        self.assertTrue(os.path.isfile(os.path.join(self.media, "slow.mp4")))
        # the upload lock is free while the look goes on: another upload is taken at once
        self.looks.answers["next.mp4"] = FULL_HD
        self.looks.gate.set()
        self.assertEqual(self.put("next.mp4")["uploaded"]["verdict"], "fine")

    def test_a_busy_node_answers_pending_and_looks_after_the_transition(self):
        busy = [True]
        self.api.clipcheck = clipcheck.ClipCheck(run=self.looks, busy=lambda: busy[0], wait=0.4, quiet=0.2)
        self.addCleanup(self.api.clipcheck.stop)
        started = time.monotonic()
        up = self.put("busy.mp4")["uploaded"]
        self.assertLess(time.monotonic() - started, 2.0)
        self.assertEqual(up["verdict"], "pending")
        self.assertEqual(self.looks.seen, [], "nothing is looked at while a transition runs")
        busy[0] = False
        end = time.monotonic() + 5
        while not self.looks.seen and time.monotonic() < end:
            time.sleep(0.05)
        self.assertEqual(len(self.looks.seen), 1, "the look is made once the transitions are quiet")

    def test_a_look_is_made_only_after_the_file_is_stored_and_named(self):
        free = []

        def look(path, stop):
            free.append(self.api._upload_lock.acquire(blocking=False))
            if free[-1]:
                self.api._upload_lock.release()
            return self.looks(path, stop)
        self.api.clipcheck = clipcheck.ClipCheck(run=look, quiet=0.0)
        self.addCleanup(self.api.clipcheck.stop)
        self.put("fine.mp4")
        self.assertEqual(self.looks.seen, [{"path": os.path.join(os.path.realpath(self.media), "fine.mp4"), "there": True, "temp": []}],
                         "the file has its name and no temporary file is left when it is looked at")
        self.assertEqual(free, [True], "the upload's lock is free by then")

    def test_a_refused_upload_is_never_looked_at(self):
        from mctl.api import ApiError
        open(os.path.join(self.media, "fine.mp4"), "w").close()
        with self.assertRaises(ApiError):
            self.put("fine.mp4")
        with self.assertRaises(ApiError):
            self.api.upload("fine2.mp4", 10, io.BytesIO(b"short").read)
        self.assertEqual(self.looks.seen, [])

    def test_stills_and_sounds_get_no_verdict(self):
        for name, kind in (("pic.png", "still"), ("song.mp3", "sound")):
            self.assertEqual(self.put(name)["uploaded"], {"name": name, "size": 10, "kind": kind})
        self.assertEqual(self.looks.seen, [], "nothing is looked at")

    def test_a_fault_of_the_check_never_costs_the_upload(self):
        with mock.patch.object(self.api.clipcheck, "check", side_effect=RuntimeError("boom")):
            up = self.put("fine.mp4")["uploaded"]
        self.assertEqual(up["verdict"], "pending")
        self.assertTrue(os.path.isfile(os.path.join(self.media, "fine.mp4")))

    def test_a_node_without_the_check_answers_as_before_with_the_kind(self):
        self.api.clipcheck = None
        self.assertEqual(self.put("fine.mp4"), {"name": "fine.mp4", "size": 10, "uploaded": {"name": "fine.mp4", "size": 10, "kind": "clip"}})

    def test_the_library_says_what_it_takes(self):
        from mctl import api as api_mod
        st, body, _ = self.call("GET", "/api/media", token=self.token)
        self.assertEqual(st, 200)
        self.assertEqual(body["limits"], {"max_upload": api_mod.MAX_UPLOAD_BYTES, "clips": list(api_mod.VIDEO_EXTENSIONS),
                                          "stills": list(api_mod.IMAGE_EXTENSIONS), "sounds": list(api_mod.AUDIO_EXTENSIONS)})
        self.assertEqual(body["max_upload"], api_mod.MAX_UPLOAD_BYTES, "the old key stays")

    def test_a_usb_import_says_the_verdict_in_its_progress(self):
        usb = os.path.join(self.tmp, "usb")
        os.makedirs(os.path.join(usb, "STICK"))
        with open(os.path.join(usb, "STICK", "heavy.mov"), "wb") as f:
            f.write(b"x" * 1000)
        self.api.usb_root = usb
        self.api.import_usb({"usb": "STICK/heavy.mov"}, None, None)
        end = time.monotonic() + 10
        while self.api.import_status({}, None, None).get("active") and time.monotonic() < end:
            time.sleep(0.05)
        st = self.api.import_status({}, None, None)
        self.assertFalse(st.get("active"), st)
        self.assertEqual(st["result"]["uploaded"]["verdict"], "heavy", st)
        self.assertEqual(st["result"]["uploaded"]["notes"], probe.advice(PRORES, "x86"))
        self.assertTrue(os.path.isfile(os.path.join(self.media, "heavy.mov")))


class ClipCheckTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, True)

    def file(self, name, data=b"abc"):
        p = os.path.join(self.d, name)
        with open(p, "wb") as f:
            f.write(data)
        return p

    def test_a_file_of_no_bytes_is_unreadable_and_mpv_never_starts(self):
        mpv = fake_mpv(self.d, 'touch "%s"\nexit 0' % os.path.join(self.d, "ran"))
        c = clipcheck.ClipCheck(mpv, quiet=0.0)
        self.addCleanup(c.stop)
        self.assertEqual(c.check(self.file("empty.mp4", b""), "pi4"), {"verdict": "unreadable", "notes": []})
        self.assertFalse(os.path.exists(os.path.join(self.d, "ran")))

    def test_a_look_stopped_by_a_transition_is_tried_again_after_it(self):
        calls = []

        def run(path, stop):
            calls.append(path)
            if len(calls) == 1:
                raise probe.ProbeStopped("stopped for a transition")
            return dict(FULL_HD)
        c = clipcheck.ClipCheck(run=run, quiet=0.0)
        self.addCleanup(c.stop)
        self.assertEqual(c.check(self.file("a.mp4"), "x86")["verdict"], "fine")
        self.assertEqual(len(calls), 2)

    def test_a_queue_that_is_full_answers_pending_at_once(self):
        gate = threading.Event()
        c = clipcheck.ClipCheck(run=lambda p, s: gate.wait(10) and dict(FULL_HD), wait=0.0, quiet=0.0)
        self.addCleanup(gate.set)
        self.addCleanup(c.stop)
        for i in range(clipcheck.MAX_QUEUE + 3):
            self.assertEqual(c.check(self.file("q%d.mp4" % i), "x86")["verdict"], "pending")
        self.assertLessEqual(len(c._queue), clipcheck.MAX_QUEUE)

    def test_stop_stops_the_look_that_runs_and_ends_the_waits(self):
        def run(path, stop):                 # a look that ends only when it is told to stop, as probe_low does
            end = time.monotonic() + 10
            while not stop() and time.monotonic() < end:
                time.sleep(0.02)
            raise probe.ProbeStopped("stopped")
        c = clipcheck.ClipCheck(run=run, wait=5.0, quiet=0.0)
        threading.Timer(0.3, c.stop).start()
        started = time.monotonic()
        self.assertEqual(c.check(self.file("a.mp4"), "x86")["verdict"], "pending")
        self.assertLess(time.monotonic() - started, 2.0, "the wait ends with the stop, not at its 5 s")
        self.assertEqual(c.check(self.file("b.mp4"), "x86")["verdict"], "pending", "nothing is queued after stop")

    def test_a_transition_during_a_real_look_kills_it_and_it_is_tried_again(self):
        d = self.d
        mpv = fake_mpv(d, 'n=$(cat "%s/n" 2>/dev/null || echo 0); echo $((n+1)) > "%s/n"\n'
                          'if [ "$n" = 0 ]; then exec sleep 30; fi\necho "$M|h264|1920|1080|30|2|aac|mp4"' % (d, d))
        busy = {"at": time.monotonic() + 0.4}
        c = clipcheck.ClipCheck(mpv, busy=lambda: time.monotonic() > busy["at"] and time.monotonic() < busy["at"] + 0.3,
                                wait=8.0, quiet=0.2)
        self.addCleanup(c.stop)
        self.assertEqual(c.check(self.file("t.mp4", b"x" * 50), "x86")["verdict"], "fine")
        with open(os.path.join(d, "n")) as f:
            self.assertEqual(f.read().strip(), "2", "the first look was stopped by the transition, the second was made after it")

    def test_a_look_stopped_three_times_is_given_up(self):
        calls = []

        def run(path, stop):
            calls.append(path)
            raise probe.ProbeStopped("stopped")
        c = clipcheck.ClipCheck(run=run, quiet=0.0)
        self.addCleanup(c.stop)
        self.assertEqual(c.check(self.file("s.mp4"), "x86")["verdict"], "pending")
        self.assertEqual(len(calls), clipcheck.STOPS)


class ProbeLowTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, True)
        self.clip = os.path.join(self.d, "c%d.mp4" % id(self))
        with open(self.clip, "wb") as f:
            f.write(os.urandom(64))

    def gone(self, pidfile):
        with open(pidfile) as f:
            pid = int(f.read().strip())
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        return False

    def test_the_answer_is_the_probe_line_and_is_cached_for_info(self):
        mpv = fake_mpv(self.d, 'echo "$M|h264|1920|1080|25.000|10.0|aac|mov,mp4"')
        info = probe.probe_low(self.clip, mpv, timeout=5)
        self.assertEqual((info["codec"], info["width"], info["fps"]), ("h264", 1920, 25.0))
        with mock.patch("mctl.probe.subprocess.run", side_effect=AssertionError("must come from the cache")):
            self.assertEqual(probe.probe(self.clip, mpv), info, "the clip's Info reads what the look found")

    def test_mpv_runs_at_the_lowest_priority_with_one_decoding_thread(self):
        said = os.path.join(self.d, "said")
        mpv = fake_mpv(self.d, 'echo "$(cut -d" " -f19,41 /proc/self/stat) $(cat /proc/self/oom_score_adj) $*" > "%s"\necho "$M|h264|2|2|25|1|aac|mp4"' % said)
        probe.probe_low(self.clip, mpv, timeout=5)
        with open(said) as f:
            nice, policy, oom, args = f.read().split(" ", 3)
        self.assertEqual(nice, "19")
        self.assertEqual(policy, "5", "SCHED_IDLE")
        self.assertEqual(oom, "1000", "first for the out-of-memory killer")
        self.assertIn("--vd-lavc-threads=1", args)
        self.assertIn("--hwdec=no", args)
        self.assertTrue(args.rstrip().endswith("-- " + self.clip))

    def test_a_file_cannot_forge_the_answer_line(self):
        # a file's tags are printed before the answer: a tag that holds the old fixed mark is not taken for it
        mpv = fake_mpv(self.d, 'echo "MCTLINFO|forged|1|1|1|1|x|y"\necho "MCTLINFO-0000000000000000|forged|1|1|1|1|x|y"\necho "$M|prores|1920|1080|25|4|aac|mov"')
        self.assertEqual(probe.probe_low(self.clip, mpv, timeout=5)["codec"], "prores")
        other = os.path.join(self.d, "o.mp4")
        with open(other, "wb") as f:
            f.write(b"y" * 10)
        with self.assertRaises(probe.ProbeError):
            probe.probe_low(other, fake_mpv(self.d, 'echo "MCTLINFO|h264|1|1|1|1|x|y"'), timeout=5)

    def test_a_look_past_its_time_kills_the_whole_group(self):
        pidfile = os.path.join(self.d, "kid")
        mpv = fake_mpv(self.d, 'sleep 30 &\necho $! > "%s"\nwait' % pidfile)
        with self.assertRaises(probe.ProbeLater):
            probe.probe_low(self.clip, mpv, timeout=0.5)
        end = time.monotonic() + 3
        while not self.gone(pidfile) and time.monotonic() < end:
            time.sleep(0.05)
        self.assertTrue(self.gone(pidfile), "a child of mpv is not left behind either")

    def test_a_file_mpv_cannot_open_is_a_probe_error(self):
        mpv = fake_mpv(self.d, 'echo "[ffmpeg] not a file it knows" >&2\nexit 2')
        with self.assertRaises(probe.ProbeError) as e:
            probe.probe_low(self.clip, mpv, timeout=5)
        self.assertNotIsInstance(e.exception, probe.ProbeLater)

    def test_a_look_past_its_time_is_killed_and_says_later(self):
        pidfile = os.path.join(self.d, "pid")
        mpv = fake_mpv(self.d, 'echo $$ > "%s"\nexec sleep 30' % pidfile)
        started = time.monotonic()
        with self.assertRaises(probe.ProbeLater):
            probe.probe_low(self.clip, mpv, timeout=0.5)
        self.assertLess(time.monotonic() - started, 4)
        self.assertTrue(self.gone(pidfile), "no mpv is left behind")

    def test_a_transition_stops_the_look_at_once(self):
        pidfile = os.path.join(self.d, "pid")
        mpv = fake_mpv(self.d, 'echo $$ > "%s"\nexec sleep 30' % pidfile)
        when = time.monotonic() + 0.3
        started = time.monotonic()
        with self.assertRaises(probe.ProbeStopped):
            probe.probe_low(self.clip, mpv, timeout=20, stop=lambda: time.monotonic() > when)
        self.assertLess(time.monotonic() - started, 3)
        self.assertTrue(self.gone(pidfile))

    @unittest.skipUnless(shutil.which("mpv"), "needs mpv")
    def test_the_real_mpv_on_bytes_that_are_no_clip(self):
        started = time.monotonic()
        with self.assertRaises(probe.ProbeError) as e:
            probe.probe_low(self.clip, "mpv", timeout=10)
        self.assertNotIsInstance(e.exception, probe.ProbeLater, "said as unreadable, not as later")
        self.assertLess(time.monotonic() - started, 5)

    def test_a_player_that_cannot_start_says_later(self):
        with self.assertRaises(probe.ProbeLater):
            probe.probe_low(self.clip, os.path.join(self.d, "no-such-mpv"), timeout=2)

    def test_an_empty_file_is_never_given_to_mpv(self):
        empty = os.path.join(self.d, "e.mp4")
        open(empty, "w").close()
        with self.assertRaises(probe.ProbeError) as e:
            probe.probe_low(empty, os.path.join(self.d, "no-such-mpv"))
        self.assertNotIsInstance(e.exception, probe.ProbeLater)


class VerdictWordsTest(unittest.TestCase):
    def test_the_words(self):
        self.assertEqual(probe.verdict(FULL_HD, "x86"), ("fine", []))
        self.assertEqual(probe.verdict(PRORES, "pi4")[0], "heavy")
        self.assertEqual(probe.verdict(dict(FULL_HD, codec=None), "pi4"), ("unreadable", []))
        self.assertEqual(probe.verdict(FILM, "x86", 60.0)[0], "note")
        self.assertEqual(probe.verdict(dict(FULL_HD, fps=50.0), "pi4")[0], "note", "1080p at 50 fps in H.264 on a Pi 4 is a note")
        self.assertEqual(probe.verdict(dict(FULL_HD, width=3840, height=2160, codec="hevc"), "pi4")[0], "note", "4K HEVC: not tested, a note")


if __name__ == "__main__":
    unittest.main()
