# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Whether a clip will play well on this node, said in the answer of its upload (D180).

Only after the file is stored and named: the upload never waits for it before that, and it can never make an upload
fail. The look is `probe.probe_low` (mpv with no outputs, one frame) and the words are `probe.verdict`, the same
sentences as the clip's Info in the Library. Off the playback path, as the thumbnails are (D166):

* one file at a time, on a worker thread of its own, from a short queue (MAX_QUEUE; a file past it is not looked at
  now, and its Info looks when it is opened);
* mpv at nice 19 and SCHED_IDLE, first for the out-of-memory killer, one decoding thread, software decoding, and
  JOB_SECONDS at most;
* nothing starts until transitions have been quiet for QUIET_SECONDS, and a look running when one begins is stopped
  and tried again after it (STOPS times at most).

The upload's answer waits WAIT_SECONDS at most. A look that is not done by then answers "pending"; it goes on, and
what it finds is in the probe's cache, so the clip's Info shows it at once later. Nothing here deletes a file: one
mpv cannot read stays stored, and the answer says so.
"""
import threading
import time

from . import probe

WAIT_SECONDS = 2.0          # the upload's answer waits this long at most
JOB_SECONDS = 20.0          # one look, then mpv is killed
QUIET_SECONDS = 5.0         # no look starts until transitions have been quiet this long (as the thumbnails)
BUSY_WAIT = 0.25            # while transitions run: how often to look again
STOPS = 3                   # a look stopped by transitions this often is given up (the Info looks when opened)
MAX_QUEUE = 20

INFO_FIELDS = ("codec", "width", "height", "fps", "duration")


class _Job:
    def __init__(self, path):
        self.path = path
        self.done = threading.Event()
        self.info = None            # the probe's fields when it read the file
        self.unreadable = False     # mpv opened nothing in it
        self.stops = 0


class ClipCheck:
    """`check(path, board, hz)` gives {"verdict", "notes"[, "info"]}. `busy()` is True while a transition runs;
    `run(path, stop)` is the look (tests give their own); `log(line)` takes a fault's line."""

    def __init__(self, mpv_bin="mpv", busy=None, run=None, log=None, wait=WAIT_SECONDS, job=JOB_SECONDS,
                 quiet=QUIET_SECONDS):
        self.mpv_bin = mpv_bin
        self.busy = busy or (lambda: False)
        self._run = run or (lambda path, stop: probe.probe_low(path, self.mpv_bin, self.job, stop))
        self.log = log or (lambda line: None)
        self.wait = wait
        self.job = job
        self.quiet = quiet
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._queue = []
        self._thread = None
        self._stop = False
        self._busy_at = None
        self.looks = 0              # looks started (for tests)

    def check(self, path, board, hz=None):
        job = _Job(path)
        with self._lock:
            if self._stop or len(self._queue) >= MAX_QUEUE:
                return pending()
            self._queue.append(job)
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._work, name="clip-check", daemon=True)
                self._thread.start()
            self._wake.notify_all()
        if not job.done.wait(self.wait):
            return pending()
        if job.unreadable:
            return {"verdict": probe.UNREADABLE, "notes": []}
        if job.info is None:
            return pending()
        word, notes = probe.verdict(job.info, board, hz)
        out = {"verdict": word, "notes": notes}
        if word != probe.UNREADABLE:
            out["info"] = {k: job.info.get(k) for k in INFO_FIELDS}
        return out

    def stop(self):
        """For good: the look running is stopped (its mpv killed) and nothing starts again."""
        with self._lock:
            self._stop = True
            waiting, self._queue = self._queue, []
            self._wake.notify_all()
        for j in waiting:
            j.done.set()

    def _busy(self):
        """True while a transition runs or ran less than `quiet` seconds ago (a fault of busy() counts as one)."""
        try:
            busy = bool(self.busy())
        except Exception:
            busy = True
        now = time.monotonic()
        if busy:
            self._busy_at = now
        return busy or (self._busy_at is not None and now - self._busy_at < self.quiet)

    def _halt(self):
        """Asked while mpv runs: True stops it (the panel stops, or a transition began)."""
        if self._stop:
            return True
        try:
            busy = bool(self.busy())
        except Exception:
            busy = True
        if busy:
            self._busy_at = time.monotonic()
        return busy

    def _work(self):
        while True:
            with self._lock:
                while not self._queue and not self._stop:
                    self._wake.wait(60.0)
                    if not self._queue and not self._stop:
                        self._thread = None     # idle for a minute: the thread ends, the next check starts one
                        return
                if self._stop:
                    return
            if self._busy():
                with self._lock:
                    self._wake.wait(BUSY_WAIT)
                continue
            with self._lock:
                if self._stop or not self._queue:
                    continue
                job = self._queue.pop(0)
            self.looks += 1
            try:
                job.info = self._run(job.path, self._halt)
            except probe.ProbeStopped:
                job.stops += 1
                with self._lock:
                    again = job.stops < STOPS and not self._stop
                    if again:
                        self._queue.append(job)     # after the transition, at the back
                if again:
                    continue
            except probe.ProbeLater:
                pass                                # says nothing of the file: pending
            except probe.ProbeError:
                job.unreadable = True
            except Exception as e:                  # a fault of this code: said, and the worker goes on
                self.log("clip check: %s" % e)
            job.done.set()


def pending():
    return {"verdict": probe.PENDING, "notes": []}
