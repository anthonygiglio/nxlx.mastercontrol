# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Small pictures of the clips and stills of the media library, for the pads and lists of the new panel (D166).

What makes them: mpv, which every node has already (the node has no ffmpeg program, and the panel's Python is the
standard library only, with no imaging library). One run of mpv opens the file, takes one frame (a tenth of the way
into a clip, on the keyframe before it; the picture of a still), scales it to fit THUMB_SIDE x THUMB_SIDE and writes it
as a JPEG with its image output (`--vo=image`). Nothing is drawn on the screen and the player is not asked anything.

Off the playback path:
* one file at a time, in a thread of its own, from a short queue that listings fill (`token`, at most MAX_QUEUE
  waiting; the rest are queued at later listings); a request never waits for a picture;
* mpv runs at the lowest CPU priority (nice 19 and SCHED_IDLE where the kernel has it), first in line for the kernel's
  out-of-memory killer (oom_score_adj 1000), with one decoding thread, software decoding only (the player keeps the
  hardware decoder), an address-space ceiling (MPV_MEMORY) and JOB_SECONDS at most;
* a still is sized from its header first, and one over STILL_PIXELS (or one whose header cannot be read) is skipped;
* nothing is made while a transition runs (`busy`), and a job running when one starts is stopped and done later.

What a failure does. A file gets no picture for good (until it changes, also after a restart) only when mpv itself
ended with an error on a file that could be read, or wrote a picture that is not a small JPEG, or when a still is too
large or of a kind that cannot be sized. Anything else is passing (mpv ran out of time or could not start, the file
could not be read, as when a drive is pulled, the state folder could not be written, an error of this code): the file
is tried again at a later listing, after a wait that grows, TRIES times at most while the panel runs, and none of this
is kept on disk. A job stopped by `stop` or by a transition is not counted.

The cache is one folder on the node (`folder`, the state folder's thumbs/) with an index. A picture's name is a hash
of the file's real path, size and modified time (not its inode, which exFAT changes at each mount), so a file replaced
under its name gets a new one; the old one is removed when it is noticed. The folder is bounded (MAX_FILES, MAX_BYTES):
when it is full of pictures of files that exist, no more are made, and those files keep the plain tile. Only the
pictures of files that are gone are removed: at once for a file deleted or renamed from the panel (`forget`), at the
next sweep (once a minute when idle) for one deleted some other way, when its folder is there and the file is not (a
media drive that is out keeps its pictures), or one that changed.

The index is written at most every SAVE_SECONDS or SAVE_EVERY changes, and at `stop`: to a temporary file, synced,
then renamed over the old one. A picture on disk the index does not name (the index was lost or not yet written) is
kept and taken back when its file is listed again; one not claimed within ORPHAN_SECONDS is removed.

The Pi 3 stays on the classic panel, which shows no thumbnails, so it makes none (`enabled` is False there), and
NXLX_THUMBNAILS=off in the node's environment file (/etc/nxlx/nxlx.env) switches them off on any node (`switched_on`).
"""
import hashlib
import json
import os
import resource
import shutil
import signal
import subprocess
import tempfile
import threading
import time

THUMB_SIDE = 320                    # the long side at most, in pixels
THUMB_MAX_BYTES = 200 * 1024        # a thumbnail bigger than this is refused (a 1080p or 4K test clip gave about 5 KB)
JPEG_QUALITY = 75
JOB_SECONDS = 15.0                  # one file, then mpv is killed
REST_SECONDS = 0.25                 # between two files
BUSY_WAIT = 1.0                     # while a transition runs: how often to look again
POLL_SECONDS = 0.1                  # while mpv runs: how often to look for a transition or a stop
MAX_QUEUE = 50                      # files waiting; more are queued by later listings
MAX_FILES = 3000
MAX_BYTES = 48 * 1024 * 1024
MAX_FAILED = 5000                   # failures kept; the oldest are forgotten (and so tried once more)
TRIES = 3                           # passing failures of one file while the panel runs
RETRY_WAITS = (30.0, 120.0, 480.0)  # seconds before the next try, after the 1st, 2nd and 3rd passing failure
SWEEP_SECONDS = 60.0
SAVE_SECONDS = 5.0
SAVE_EVERY = 20
ORPHAN_SECONDS = 3600.0
STILL_PIXELS = 40 * 1000 * 1000     # a still larger than this is skipped
STILL_HEADER = 1024 * 1024          # how much of a still is read to find its size
MPV_MEMORY = 512 * 1024 * 1024      # address space for mpv (RLIMIT_AS): a 4K HEVC clip needed about 165 MB of memory
INDEX = "index.json"

VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".wmv")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".gif")
OFF_WORDS = ("0", "off", "no", "false")


def switched_on(env=None):
    """False when the node's environment says NXLX_THUMBNAILS=off (or 0, no, false); on by default."""
    env = os.environ if env is None else env
    return str(env.get("NXLX_THUMBNAILS", "on")).strip().lower() not in OFF_WORDS


def wanted(name):
    """True for a clip or a still (a sound has no picture)."""
    return isinstance(name, str) and name.lower().endswith(VIDEO_EXTENSIONS + IMAGE_EXTENSIONS)


def key_of(path, st):
    """The cache name of a file as it is now: a new one when the file is replaced, moved or changed. The inode is
    left out: exFAT and FAT drives give new inode numbers at each mount."""
    raw = "%s\0%d\0%d" % (path, st.st_size, st.st_mtime_ns)
    return hashlib.sha256(raw.encode("utf-8", "surrogateescape")).hexdigest()[:32]


def _is_key(name):
    return len(name) == 32 and all(c in "0123456789abcdef" for c in name)


def jpeg_size(data):
    """(width, height) from a JPEG's frame header, else None. Nothing is decoded."""
    if not data.startswith(b"\xff\xd8\xff"):
        return None
    i, n = 2, len(data)
    while i + 4 <= n:
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        if marker == 0xFF:
            i += 1
            continue
        if marker in (0x01, 0xD8) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        if marker in (0xD9, 0xDA):
            return None
        length = int.from_bytes(data[i + 2:i + 4], "big")
        if length < 2:
            return None
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if i + 9 > n:
                return None
            return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
        i += 2 + length
    return None


def image_size(data):
    """(width, height) of a PNG, JPEG, GIF or BMP from its header (whatever its name says), else None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 24 and data[12:16] == b"IHDR":
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if data[:6] in (b"GIF87a", b"GIF89a") and len(data) >= 10:
        return int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
    if data.startswith(b"BM") and len(data) >= 26:
        if int.from_bytes(data[14:18], "little") == 12:         # the old OS/2 header: 16-bit sides
            return int.from_bytes(data[18:20], "little"), int.from_bytes(data[20:22], "little")
        return abs(int.from_bytes(data[18:22], "little", signed=True)), abs(int.from_bytes(data[22:26], "little", signed=True))
    return jpeg_size(data)


try:                                    # prctl, looked up here: nothing is imported in the child after the fork
    import ctypes
    _PRCTL = ctypes.CDLL(None).prctl
except (ImportError, OSError, AttributeError):
    _PRCTL = None
PR_SET_PDEATHSIG = 1


def _child_setup():
    """In mpv's process, before it starts: killed if the panel goes (so no mpv is left behind), the lowest CPU
    priority, first for the out-of-memory killer, and an address-space ceiling so a file that makes the decoder ask
    for too much fails instead of taking the node's memory."""
    if _PRCTL is not None:
        try:
            _PRCTL(PR_SET_PDEATHSIG, int(signal.SIGKILL))
        except Exception:
            pass
    try:
        os.nice(19)
    except OSError:
        pass
    if hasattr(os, "sched_setscheduler") and hasattr(os, "SCHED_IDLE"):
        try:
            os.sched_setscheduler(0, os.SCHED_IDLE, os.sched_param(0))
        except OSError:
            pass
    try:
        fd = os.open("/proc/self/oom_score_adj", os.O_WRONLY)
        try:
            os.write(fd, b"1000")
        finally:
            os.close(fd)
    except OSError:
        pass
    try:
        resource.setrlimit(resource.RLIMIT_AS, (MPV_MEMORY, MPV_MEMORY))
    except (ValueError, OSError):
        pass


def mpv_args(mpv_bin, path, outdir):
    """mpv's arguments for one thumbnail: a list, never a shell; no configuration, scripts or playlists; the path after --."""
    args = [mpv_bin, "--no-config", "--really-quiet", "--no-terminal", "--no-audio", "--ao=null", "--hwdec=no",
            "--vd-lavc-threads=1", "--hr-seek=no", "--load-scripts=no", "--ytdl=no", "--osc=no",
            "--load-unsafe-playlists=no", "--access-references=no", "--sub-auto=no", "--audio-file-auto=no",
            "--frames=1",
            "--vf=lavfi=[scale=%d:%d:force_original_aspect_ratio=decrease]" % (THUMB_SIDE, THUMB_SIDE),
            "--vo=image", "--vo-image-format=jpg", "--vo-image-jpeg-quality=%d" % JPEG_QUALITY,
            "--vo-image-outdir=" + outdir]
    if path.lower().endswith(VIDEO_EXTENSIONS):
        args.append("--start=10%")      # past a fade from black at the start, on the keyframe before it (no hr-seek)
    return args + ["--", path]


def _readable(path, key):
    """True when the file is there as it was queued (same key) and its first byte can be read."""
    try:
        st = os.stat(path)
        if key_of(path, st) != key:
            return False
        with open(path, "rb") as f:
            f.read(1)
        return True
    except OSError:
        return False


def _unlink(paths):
    for p in paths:
        try:
            os.unlink(p)
        except OSError:
            pass


# What one job came to (_make): its picture is made; no picture for good; try again later; done again at once (a
# transition began); dropped (the panel stops, the file changed or the cache is full).
MADE, FAILED, PASSING, AGAIN, DROPPED = "made", "failed", "passing", "again", "dropped"


class Thumbs:
    """The thumbnail cache and its one worker. `run(args, timeout)` runs mpv (tests give their own) and answers "ok",
    "failed" (mpv's error), "timeout", "stopped", "again" (a transition began) or "error" (mpv could not start); True
    and False stand for "ok" and "failed". `busy()` is True while nothing should be made (a transition runs)."""

    def __init__(self, folder, mpv_bin="mpv", enabled=True, busy=None, run=None, log=None, clock=time.monotonic,
                 rest=REST_SECONDS, max_files=MAX_FILES, max_bytes=MAX_BYTES):
        self.folder = folder
        self.mpv_bin = mpv_bin
        self.enabled = bool(enabled)
        self.busy = busy or (lambda: False)
        self._run_fn = run or self._run_mpv
        self.log = log or (lambda line: None)
        self.clock = clock
        self.rest = rest
        self.max_files = max_files
        self.max_bytes = max_bytes
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._save_lock = threading.Lock()  # one index write at a time, outside _lock
        self._queue = []                # [(path, key)], oldest first
        self._queued = set()            # keys in the queue
        self._ready = {}                # key -> path, pictures on disk
        self._sizes = {}                # key -> bytes, of the pictures in _ready and _orphans
        self._orphans = {}              # key -> bytes: pictures on disk the index did not name, until claimed
        self._by_path = {}              # path -> key of its picture on disk
        self._failed = {}               # key -> path: no picture for good (kept in the index)
        self._retry = {}                # key -> [passing failures, not before (clock)]: in memory only
        self._thread = None
        self._stop = False
        self._child = None              # the mpv working now, for stop()
        self._working = None            # the key being made
        self._swept = clock()
        self._loaded_at = clock()
        self._dirty = 0                 # changes not yet in the index
        self._saved_at = clock()
        if self.enabled:
            self._load()

    # --- the folder ------------------------------------------------------------------------------------------------
    def _ensure(self):
        os.makedirs(self.folder, mode=0o750, exist_ok=True)
        if os.path.islink(self.folder) or not os.path.isdir(self.folder):
            raise OSError("the thumbnail folder is not a plain folder")

    def _load(self):
        """The index from disk: what exists and what failed. A picture the index does not name is kept as an orphan
        (claimed by its key when its file is listed); anything else in the folder (a job's folder left by a power
        cut, a temporary index) is removed. A missing, empty or broken index loses no picture."""
        try:
            self._ensure()
            names = os.listdir(self.folder)
        except OSError:
            return
        try:
            with open(os.path.join(self.folder, INDEX), "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            data = {}
        ready = data.get("ready") if isinstance(data, dict) else None
        failed = data.get("failed") if isinstance(data, dict) else None
        ready = ready if isinstance(ready, dict) else {}
        for key, path in (failed if isinstance(failed, dict) else {}).items():
            if isinstance(path, str) and _is_key(key):
                self._failed[key] = path
        for name in names:
            where = os.path.join(self.folder, name)
            stem, ext = os.path.splitext(name)
            if name == INDEX:
                continue
            if ext == ".jpg" and _is_key(stem) and not os.path.islink(where):
                try:
                    size = os.stat(where).st_size
                except OSError:
                    continue
                self._sizes[stem] = size
                path = ready.get(stem)
                if isinstance(path, str):
                    self._ready[stem] = path
                    self._by_path[path] = stem
                else:
                    self._orphans[stem] = size
                continue
            try:
                if os.path.isdir(where) and not os.path.islink(where):
                    shutil.rmtree(where, ignore_errors=True)
                else:
                    os.unlink(where)
            except OSError:
                pass

    def _changed(self, n=1):
        """(under the lock) the index has n changes more to write."""
        self._dirty += n

    def _save_maybe(self, force=False):
        """Write the index when it is due: SAVE_SECONDS since the last write or SAVE_EVERY changes, or now (force).
        Written outside the lock: to a temporary file, synced, then renamed over the old one."""
        with self._lock:
            if not self._dirty or not (force or self._dirty >= SAVE_EVERY or self.clock() - self._saved_at >= SAVE_SECONDS):
                return False
            body = json.dumps({"ready": dict(self._ready), "failed": dict(self._failed)}, separators=(",", ":"))
            dirty, self._dirty, self._saved_at = self._dirty, 0, self.clock()
        with self._save_lock:
            try:
                self._ensure()
                fd, tmp = tempfile.mkstemp(prefix=".index-", suffix=".tmp", dir=self.folder)
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as f:
                        f.write(body)
                        f.flush()
                        os.fsync(f.fileno())
                    os.replace(tmp, os.path.join(self.folder, INDEX))
                except BaseException:
                    _unlink([tmp])
                    raise
                try:
                    d = os.open(self.folder, os.O_RDONLY)
                    try:
                        os.fsync(d)
                    finally:
                        os.close(d)
                except OSError:
                    pass
                return True
            except OSError as e:
                self.log("thumbnails: the index could not be written: %s" % e)
                with self._lock:
                    self._dirty += dirty          # tried again at the next turn
                return False

    def _drop(self, key):
        """(under the lock) Forget one picture; answers the file to remove once the lock is let go."""
        path = self._ready.pop(key, None)
        self._orphans.pop(key, None)
        self._sizes.pop(key, None)
        if path is not None and self._by_path.get(path) == key:
            del self._by_path[path]
        self._changed()
        return os.path.join(self.folder, key + ".jpg")

    def _full(self, extra=0):
        """(under the lock) True when the pictures on disk, those waiting and `extra` more reach a bound."""
        count = len(self._ready) + len(self._orphans) + len(self._queue) + (1 if self._working else 0) + extra
        return count > self.max_files or sum(self._sizes.values()) >= self.max_bytes

    # --- what the panel asks ---------------------------------------------------------------------------------------
    def token(self, path):
        """The key of the picture of the file at `path` (a real path the caller checked) if it is made, else None,
        and then it is queued unless it failed for good, waits for its next try, the queue is long or the cache is
        full. Never waits for mpv, and nothing is read or written on disk under the lock."""
        if not self.enabled or not wanted(path):
            return None
        try:
            st = os.stat(path)
        except OSError:
            return None
        key = key_of(path, st)
        gone = []
        with self._lock:
            if key in self._ready:
                return key
            if key in self._orphans:                # a picture the index had lost: its file is back
                del self._orphans[key]
                old = self._by_path.get(path)
                if old is not None:
                    gone.append(self._drop(old))
                self._ready[key] = path
                self._by_path[path] = key
                self._changed()
                self._wake.notify()
                answer = key
            else:
                answer = None
                old = self._by_path.get(path)
                if old is not None:                 # the file changed: its old picture is not shown again
                    gone.append(self._drop(old))
                    self._wake.notify()
                retry = self._retry.get(key)
                waiting = retry is not None and (retry[0] >= TRIES or self.clock() < retry[1])
                if not (key in self._failed or key in self._queued or key == self._working or waiting
                        or len(self._queue) >= MAX_QUEUE or self._full(1)):
                    self._queue.append((path, key))
                    self._queued.add(key)
                    self._start()
                    self._wake.notify()
        _unlink(gone)
        return answer

    def read(self, path):
        """(jpeg bytes, key) of the file's thumbnail as the file is now, or None."""
        key = self.token(path)
        if key is None:
            return None
        try:
            with open(os.path.join(self.folder, key + ".jpg"), "rb") as f:
                data = f.read(THUMB_MAX_BYTES + 1)
        except OSError:
            return None
        if len(data) > THUMB_MAX_BYTES:
            return None
        return data, key

    def forget(self, path):
        """The file at `path` was deleted or renamed by the panel: its picture goes now."""
        gone = []
        with self._lock:
            key = self._by_path.get(path)
            if key is not None:
                gone.append(self._drop(key))
                self._start()
                self._wake.notify()
        _unlink(gone)

    # --- the worker ------------------------------------------------------------------------------------------------
    def _start(self):
        """(under the lock)"""
        if self.enabled and (self._thread is None or not self._thread.is_alive()):
            self._stop = False
            self._thread = threading.Thread(target=self._work, name="thumbnails", daemon=True)
            self._thread.start()

    def stop(self, timeout=10.0):
        """End the worker (and the mpv it runs), then write the index. True when it ended."""
        with self._lock:
            self._stop = True
            self._wake.notify_all()
            child = self._child
        if child is not None:
            try:
                child.kill()
            except OSError:
                pass
        t = self._thread
        ended = True
        if t is not None:
            t.join(timeout)
            ended = not t.is_alive()
        self._save_maybe(force=True)
        return ended

    def idle(self):
        """True when nothing is waiting or being made (for tests)."""
        with self._lock:
            return not self._queue and self._child is None and not self._working

    def _work(self):
        while True:
            with self._lock:
                if self._stop:
                    return
                if not self._queue:
                    self._wake.wait(SAVE_SECONDS if self._dirty else SWEEP_SECONDS)
                    if self._stop:
                        return
                waiting = bool(self._queue)
            if not waiting:
                if self.clock() - self._swept >= SWEEP_SECONDS:
                    self.sweep_now()
                self._save_maybe()
                continue
            if self.busy():                     # a transition runs: nothing is made until it ends
                with self._lock:
                    self._wake.wait(BUSY_WAIT)
                continue
            with self._lock:
                if self._stop or not self._queue:
                    continue
                path, key = self._queue.pop(0)
                self._working = key
            try:
                outcome, size = self._make(path, key)
            except Exception as e:              # a fault of this code: passing, the worker goes on
                self.log("thumbnails: %s: %s" % (os.path.basename(path), e))
                outcome, size = PASSING, 0
            gone = []
            with self._lock:
                self._working = None
                self._queued.discard(key)
                gone = self._settle(path, key, outcome, size)
            _unlink(gone)
            self._save_maybe()
            if self.rest:
                with self._lock:
                    if not self._stop:
                        self._wake.wait(self.rest)

    def _settle(self, path, key, outcome, size):
        """(under the lock) What a job came to, in the dictionaries; answers the files to remove."""
        gone = []
        if outcome == MADE:
            old = self._by_path.get(path)
            if old is not None and old != key:
                gone.append(self._drop(old))
            self._ready[key] = path
            self._sizes[key] = size
            self._by_path[path] = key
            self._retry.pop(key, None)
            self._changed()
        elif outcome == FAILED:
            self._failed[key] = path
            while len(self._failed) > MAX_FAILED:
                del self._failed[next(iter(self._failed))]
            self._retry.pop(key, None)
            self._changed()
        elif outcome == PASSING:
            retry = self._retry.setdefault(key, [0, 0.0])
            retry[0] += 1
            retry[1] = self.clock() + RETRY_WAITS[min(retry[0], len(RETRY_WAITS)) - 1]
        elif outcome == AGAIN and not self._stop and key not in self._queued:
            self._queue.insert(0, (path, key))      # a transition began: first in line once it ends
            self._queued.add(key)
        return gone

    def _make(self, path, key):
        """Make one picture (nothing under the lock). Answers (outcome, bytes)."""
        if not _readable(path, key):                # gone, changed, a drive pulled: a later listing says what it is now
            return PASSING, 0
        with self._lock:
            if self._stop:
                return DROPPED, 0
            if len(self._ready) + len(self._orphans) >= self.max_files or sum(self._sizes.values()) >= self.max_bytes:
                return DROPPED, 0                   # full of pictures of files that exist: this one keeps the plain tile
        if path.lower().endswith(IMAGE_EXTENSIONS):
            try:
                with open(path, "rb") as f:
                    head = f.read(STILL_HEADER)
            except OSError:
                return PASSING, 0
            size = image_size(head)
            if size is None or size[0] < 1 or size[1] < 1 or size[0] * size[1] > STILL_PIXELS:
                self.log("thumbnails: %s: %s" % (os.path.basename(path), "too large a still" if size else "a still of unknown size"))
                return FAILED, 0
        try:
            self._ensure()
            work = tempfile.mkdtemp(prefix=".work-", dir=self.folder)
        except OSError as e:
            self.log("thumbnails: the folder cannot be written: %s" % e)
            return PASSING, 0
        try:
            ran = self._run_fn(mpv_args(self.mpv_bin, path, work), JOB_SECONDS)
            ran = {True: "ok", False: "failed"}.get(ran, ran)
            if ran == "stopped":
                return DROPPED, 0
            if ran == "again":
                return AGAIN, 0
            if ran == "failed":
                return (FAILED, 0) if _readable(path, key) else (PASSING, 0)
            if ran != "ok":                         # out of time, could not start
                return PASSING, 0
            data = self._result(work)
            if data is None:
                return FAILED, 0
            try:
                tmp = os.path.join(work, "thumb.jpg")
                with open(tmp, "wb") as f:
                    f.write(data)
                os.chmod(tmp, 0o640)
                os.replace(tmp, os.path.join(self.folder, key + ".jpg"))
            except OSError as e:                    # full or read-only: passing
                self.log("thumbnails: the folder cannot be written: %s" % e)
                return PASSING, 0
            return MADE, len(data)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    @staticmethod
    def _result(work):
        """The one JPEG mpv wrote, checked: a JPEG, within the size and the side. Else None."""
        try:
            names = [n for n in os.listdir(work) if n.endswith(".jpg")]
        except OSError:
            return None
        if len(names) != 1:
            return None
        where = os.path.join(work, names[0])
        if os.path.islink(where) or not os.path.isfile(where):
            return None
        with open(where, "rb") as f:
            data = f.read(THUMB_MAX_BYTES + 1)
        if len(data) > THUMB_MAX_BYTES:
            return None
        size = jpeg_size(data)
        if size is None or not (1 <= size[0] <= THUMB_SIDE and 1 <= size[1] <= THUMB_SIDE):
            return None
        return data

    def _run_mpv(self, args, timeout):
        """Run mpv with a deadline; stopped at once when the panel stops or a transition begins."""
        # HOME is the job's own folder, so nothing mpv might keep lands in the service's home
        outdir = [a for a in args if a.startswith("--vo-image-outdir=")][0].split("=", 1)[1]
        env = {"PATH": "/usr/bin:/bin", "MALLOC_ARENA_MAX": "2", "HOME": outdir}
        try:
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     preexec_fn=_child_setup, env=env, close_fds=True)
        except OSError as e:
            self.log("thumbnails: mpv could not start: %s" % e)
            return "error"
        with self._lock:
            self._child = child
        end = time.monotonic() + timeout
        why = None
        try:
            while True:
                try:
                    child.wait(POLL_SECONDS)
                    break
                except subprocess.TimeoutExpired:
                    pass
                if self._stop:
                    why = "stopped"
                elif self.busy():
                    why = "again"
                elif time.monotonic() > end:
                    why = "timeout"
                if why:
                    child.kill()
                    child.wait()
                    return why
        finally:
            with self._lock:
                self._child = None
        if self._stop:
            return "stopped"
        if child.returncode < 0:                    # killed by a signal it did not send itself (the kernel's OOM killer)
            return "timeout"
        return "ok" if child.returncode == 0 else "failed"

    # --- the sweep -------------------------------------------------------------------------------------------------
    def sweep_now(self):
        """Pictures and failures of files that are gone from a folder that is there, or that changed since, and
        orphans not claimed in ORPHAN_SECONDS. The files are looked at outside the lock."""
        self._swept = self.clock()
        with self._lock:
            ready = list(self._ready.items())
            failed = list(self._failed.items())
            stale = self.clock() - self._loaded_at >= ORPHAN_SECONDS
            orphans = list(self._orphans) if stale else []

        def gone(key, path):
            try:
                return key_of(path, os.stat(path)) != key
            except FileNotFoundError:
                return os.path.isdir(os.path.dirname(path))
            except OSError:
                return False

        drop = [k for k, p in ready if gone(k, p)]
        unfail = [k for k, p in failed if gone(k, p)]
        files = []
        with self._lock:
            for key in drop:
                if key in self._ready:
                    files.append(self._drop(key))
            for key in orphans:
                if key in self._orphans:
                    files.append(self._drop(key))
            for key in unfail:
                if self._failed.pop(key, None) is not None:
                    self._changed()
        _unlink(files)
        self._save_maybe()
