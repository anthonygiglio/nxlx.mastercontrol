# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Small pictures of the clips and stills of the media library, for the pads and lists of the new panel (D166).

What makes them: mpv, which every node has already (the node has no ffmpeg program, and the panel's Python is the
standard library only, with no imaging library). One run of mpv opens the file, takes one frame (a tenth of the way into a clip, the picture of a still),
scales it to fit THUMB_SIDE x THUMB_SIDE and writes it as a JPEG with its image output (`--vo=image`). Nothing is
drawn on the screen and the player is not asked anything.

Off the playback path:
* one file at a time, in a thread of its own, from a queue that a listing fills (`token`); a request never waits for
  a thumbnail to be made, it gets none until one is there;
* mpv runs at the lowest CPU priority (nice 19 and SCHED_IDLE where the kernel has it), with one decoding thread,
  software decoding only (the player keeps the hardware decoder), an address-space ceiling and JOB_SECONDS at most,
  after which it is killed;
* nothing is made while a transition runs (`busy`), and there is a short rest between two files;
* a file that fails gets no thumbnail and is not tried again until the file changes (its failure is kept on disk).

The cache is one folder on the node (`folder`, the state folder's thumbs/). A thumbnail's name is a hash of the file's
real path, size, change time and inode, so a file replaced under the same name gets a new one; the old one is removed
when it is noticed. A file deleted from the panel loses its thumbnail at once (`forget`); one deleted some other way
loses it at the next sweep, when its folder is there and the file is not (a media drive that is out keeps its
thumbnails). The folder is bounded (MAX_FILES, MAX_BYTES): the oldest go first.

The Pi 3 stays on the classic panel, which shows no thumbnails, so it makes none (`enabled` is False there).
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
THUMB_MAX_BYTES = 200 * 1024        # a thumbnail bigger than this is refused (a 1080p test clip gave about 5 KB)
JPEG_QUALITY = 75
JOB_SECONDS = 15.0                  # one file, then mpv is killed
REST_SECONDS = 0.25                 # between two files
BUSY_WAIT = 1.0                     # while a transition runs: how often to look again
MAX_QUEUE = 2000                    # files waiting; more are asked for again by the next listing
MAX_FILES = 3000
MAX_BYTES = 48 * 1024 * 1024
MAX_FAILED = 5000                   # failures kept; the oldest are forgotten (and so tried once more)
SWEEP_SECONDS = 60.0
MPV_MEMORY = 1536 * 1024 * 1024     # address space for mpv (RLIMIT_AS), as mctl/overlay.py does for its runs
INDEX = "index.json"

VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".wmv")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".gif")


def wanted(name):
    """True for a clip or a still (a sound has no picture)."""
    return isinstance(name, str) and name.lower().endswith(VIDEO_EXTENSIONS + IMAGE_EXTENSIONS)


def key_of(path, st):
    """The cache name of a file as it is now: a new one when the file is replaced, moved or changed."""
    raw = "%s\0%d\0%d\0%d" % (path, st.st_size, st.st_mtime_ns, st.st_ino)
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


try:                                    # prctl, looked up here: nothing is imported in the child after the fork
    import ctypes
    _PRCTL = ctypes.CDLL(None).prctl
except (ImportError, OSError, AttributeError):
    _PRCTL = None
PR_SET_PDEATHSIG = 1


def _child_setup():
    """In mpv's process, before it starts: killed if the panel goes (so no mpv is left behind), the lowest CPU
    priority, and an address-space ceiling so a file that makes the decoder ask for too much fails instead of taking
    the node's memory."""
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


class Thumbs:
    """The thumbnail cache and its one worker. `run(args, timeout)` runs mpv (tests give their own); `busy()` is True
    while nothing should be made (a transition runs)."""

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
        self._queue = []                # [(path, key)], oldest first
        self._queued = set()            # keys in the queue
        self._ready = {}                # key -> path, thumbnails on disk
        self._by_path = {}              # path -> key of its thumbnail on disk
        self._failed = {}               # key -> path, files that gave none
        self._thread = None
        self._stop = False
        self._child = None              # the mpv working now, for stop()
        self._working = False           # a file is being made
        self._swept = 0.0
        self._loaded = False

    # --- the folder ------------------------------------------------------------------------------------------------
    def _ensure(self):
        os.makedirs(self.folder, mode=0o750, exist_ok=True)
        if os.path.islink(self.folder) or not os.path.isdir(self.folder):
            raise OSError("the thumbnail folder is not a plain folder")

    def _load(self):
        """The index from disk, once: what exists and what failed. A file in the folder the index does not name (left
        by a power cut) is removed, and so is an index entry whose file is gone."""
        if self._loaded:
            return
        self._loaded = True
        if not self.enabled:
            return
        try:
            self._ensure()
            with open(os.path.join(self.folder, INDEX), "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            data = {}
        ready = data.get("ready") if isinstance(data, dict) else None
        failed = data.get("failed") if isinstance(data, dict) else None
        for key, path in (ready or {}).items():
            if isinstance(path, str) and _is_key(key) and os.path.isfile(os.path.join(self.folder, key + ".jpg")):
                self._ready[key] = path
                self._by_path[path] = key
        for key, path in (failed or {}).items():
            if isinstance(path, str) and _is_key(key):
                self._failed[key] = path
        try:
            names = os.listdir(self.folder)
        except OSError:
            names = []
        for name in names:
            stem, ext = os.path.splitext(name)
            if name == INDEX or (ext == ".jpg" and stem in self._ready):
                continue
            where = os.path.join(self.folder, name)
            try:
                if os.path.isdir(where) and not os.path.islink(where):
                    shutil.rmtree(where, ignore_errors=True)
                else:
                    os.unlink(where)
            except OSError:
                pass

    def _save(self):
        """Write the index (under the lock). Atomic: a reader sees the old one or the new one."""
        try:
            self._ensure()
            tmp = os.path.join(self.folder, ".index-%d.tmp" % os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"ready": self._ready, "failed": self._failed}, f, separators=(",", ":"))
            os.replace(tmp, os.path.join(self.folder, INDEX))
        except OSError:
            pass

    def _drop(self, key):
        """Remove one thumbnail (under the lock)."""
        path = self._ready.pop(key, None)
        if path is not None and self._by_path.get(path) == key:
            del self._by_path[path]
        try:
            os.unlink(os.path.join(self.folder, key + ".jpg"))
        except OSError:
            pass

    # --- what the panel asks ---------------------------------------------------------------------------------------
    def token(self, path):
        """The key of the thumbnail of the file at `path` (a real path the caller checked) if it is made, else None,
        and then it is put in the queue unless it failed before. Never waits for mpv."""
        if not self.enabled or not wanted(path):
            return None
        try:
            st = os.stat(path)
        except OSError:
            return None
        key = key_of(path, st)
        with self._lock:
            self._load()
            if key in self._ready:
                return key
            old = self._by_path.get(path)
            if old is not None:                     # the file changed: its old picture is not shown again
                self._drop(old)
                self._save()
            if key in self._failed or key in self._queued or len(self._queue) >= MAX_QUEUE:
                return None
            self._queue.append((path, key))
            self._queued.add(key)
            self._start()
            self._wake.notify()
        return None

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
        """The file at `path` was deleted or renamed by the panel: its thumbnail goes now."""
        with self._lock:
            self._load()
            key = self._by_path.get(path)
            if key is not None:
                self._drop(key)
                self._save()

    # --- the worker ------------------------------------------------------------------------------------------------
    def _start(self):
        if self._thread is None or not self._thread.is_alive():
            self._stop = False
            self._thread = threading.Thread(target=self._work, name="thumbnails", daemon=True)
            self._thread.start()

    def stop(self, timeout=10.0):
        """End the worker (and the mpv it runs). True when it ended."""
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
        if t is not None:
            t.join(timeout)
            return not t.is_alive()
        return True

    def idle(self):
        """True when nothing is waiting or being made (for tests)."""
        with self._lock:
            return not self._queue and self._child is None and not self._working

    def _work(self):
        while True:
            with self._lock:
                while not self._queue and not self._stop:
                    self._wake.wait(SWEEP_SECONDS)
                    if not self._queue and not self._stop:
                        self._sweep_locked()
                if self._stop:
                    return
                path, key = self._queue[0]
            if self.busy():                     # a transition runs: nothing is made until it ends
                with self._lock:
                    self._wake.wait(BUSY_WAIT)
                continue
            with self._lock:
                if self._stop:
                    return
                self._queue.pop(0)
                self._working = True
            try:
                self._make(path, key)
            except Exception as e:              # a worker that dies makes no more thumbnails: it says why and goes on
                self.log("thumbnails: %s: %s" % (os.path.basename(path), e))
                with self._lock:
                    self._fail(path, key)
            finally:
                with self._lock:
                    self._queued.discard(key)
                    self._working = False
            if self.rest:
                with self._lock:
                    if not self._stop:
                        self._wake.wait(self.rest)

    def _fail(self, path, key):
        self._failed[key] = path
        while len(self._failed) > MAX_FAILED:
            del self._failed[next(iter(self._failed))]
        self._save()

    def _make(self, path, key):
        """Make one thumbnail. A file that changed since it was queued is left for the next listing."""
        try:
            st = os.stat(path)
        except OSError:
            return
        if key_of(path, st) != key:
            return
        self._ensure()
        work = tempfile.mkdtemp(prefix=".work-", dir=self.folder)
        try:
            ok = self._run_fn(mpv_args(self.mpv_bin, path, work), JOB_SECONDS)
            data = self._result(work) if ok else None
            with self._lock:
                if data is None:
                    self._fail(path, key)
                    return
                tmp = os.path.join(work, "thumb.jpg")
                with open(tmp, "wb") as f:
                    f.write(data)
                os.chmod(tmp, 0o640)
                os.replace(tmp, os.path.join(self.folder, key + ".jpg"))
                old = self._by_path.get(path)
                if old is not None and old != key:
                    self._drop(old)
                self._ready[key] = path
                self._by_path[path] = key
                self._bound()
                self._save()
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
        """Run mpv with a deadline; True when it ended well."""
        # HOME is the job's own folder, so nothing mpv might keep lands in the service's home
        outdir = [a for a in args if a.startswith("--vo-image-outdir=")][0].split("=", 1)[1]
        env = {"PATH": "/usr/bin:/bin", "MALLOC_ARENA_MAX": "2", "HOME": outdir}
        try:
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     preexec_fn=_child_setup, env=env, close_fds=True)
        except OSError as e:
            self.log("thumbnails: mpv could not start: %s" % e)
            return False
        with self._lock:
            self._child = child
        try:
            child.wait(timeout)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
            return False
        finally:
            with self._lock:
                self._child = None
        return child.returncode == 0

    # --- bounds ----------------------------------------------------------------------------------------------------
    def _bound(self):
        """Keep the folder within MAX_FILES and MAX_BYTES (under the lock): the oldest thumbnails go first."""
        rows = []
        for key in list(self._ready):
            try:
                st = os.stat(os.path.join(self.folder, key + ".jpg"))
            except OSError:
                self._ready.pop(key, None)
                continue
            rows.append((st.st_mtime_ns, key, st.st_size))
        rows.sort()
        total = sum(r[2] for r in rows)
        while rows and (len(rows) > self.max_files or total > self.max_bytes):
            _t, key, size = rows.pop(0)
            total -= size
            self._drop(key)
        self._by_path = {p: k for p, k in self._by_path.items() if k in self._ready}

    def _sweep_locked(self):
        """Thumbnails of files that are gone from a folder that is there (under the lock, at most once a minute)."""
        now = self.clock()
        if now - self._swept < SWEEP_SECONDS:
            return
        self._swept = now
        self.sweep_now()

    def sweep_now(self):
        """(under the lock) The sweep itself; tests call it straight."""
        changed = False
        for key, path in list(self._ready.items()):
            if os.path.isdir(os.path.dirname(path)) and not os.path.isfile(path):
                self._drop(key)
                changed = True
        for key, path in list(self._failed.items()):
            if os.path.isdir(os.path.dirname(path)) and not os.path.isfile(path):
                del self._failed[key]
                changed = True
        if changed:
            self._save()
