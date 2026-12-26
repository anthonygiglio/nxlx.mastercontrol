# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Small pictures of the clips and stills of the media library, for the pads and lists of the new panel (D166).

What makes them: mpv, which every node has already (the node has no ffmpeg program, and the panel's Python is the
standard library only, with no imaging library). One run of mpv opens the file, takes one frame (a tenth of the way
into a clip, on the keyframe before it; the picture of a still), scales it to fit THUMB_SIDE x THUMB_SIDE and writes it
as a JPEG with its image output (`--vo=image`). Nothing is drawn on the screen and the player is not asked anything.
The image output writes a frame at its display size (an anamorphic DVD of 720 x 480 is shown 853 wide), so the frame
is made of square pixels before it is fitted (`GRAPH`). A clip that gives no picture a tenth of the way in (a length
the file gets wrong, a seek past its end, a frame there mpv cannot write) is tried once more from its start.

Off the playback path:
* one file at a time, in a thread of its own, from a short queue that listings fill (`token`, at most MAX_QUEUE
  waiting; the rest are queued at later listings); a request never waits for a picture;
* mpv runs at the lowest CPU priority (nice 19 and SCHED_IDLE where the kernel has it), first in line for the kernel's
  out-of-memory killer (oom_score_adj 1000), with one decoding thread and one filter thread, software decoding only
  (the player keeps the hardware decoder), and JOB_SECONDS at most. Its memory is bounded by what it is given, not by
  an address-space ceiling (which fails by the number of processors): a still is sized from its header first and one
  over STILL_PIXELS or STILL_COST is skipped; a 4K HEVC clip took about 200 MB at any number of processors;
* nothing starts until transitions have been quiet for QUIET_SECONDS, and a job running when one begins is stopped
  and done later (at the back of the queue once it was stopped twice).

What a failure does. A file gets no picture for good (until it changes, also after a restart) only when mpv itself
ended with an error on a file that could be read, or wrote a picture that is not a small JPEG (for a clip, at both
of its starts), or when a still is too
large or of a kind that cannot be sized; each is said once in the journal. Anything else is passing (mpv ran out of
time or could not start, the file could not be read, as when a drive is pulled, the state folder could not be written,
a fault of this code): the file is tried again at a later listing, after a wait that grows, TRIES times at most while
the panel runs, and none of this is kept on disk. A job stopped by `stop` or by a transition is not counted. The
failures in the index carry FAILED_VERSION: a release that raises it tries them all again.

The cache is one folder on the node (`folder`, the state folder's thumbs/) with an index. A picture's name is a hash
of the file's real path, size and modified time (not its inode, which exFAT changes at each mount), so a file replaced
under its name gets a new one; the old one is removed when it is noticed. A file deleted or renamed from the panel
loses its picture at once (`forget`). Any other picture is kept, also one whose file is not there now: every media
drive is mounted at the same place, so a missing file may be on a drive that is out. The folder is bounded (MAX_FILES,
MAX_BYTES): when a picture of a file that is there needs room, pictures of files that are not there go, oldest first;
a picture of a file that is there is never removed for room, so when the cache is full of those no more are made, and
the other files keep the plain tile.

The index is written at most every SAVE_SECONDS or SAVE_EVERY changes, and at `stop`: to a temporary file, synced,
then renamed over the old one. A picture on disk the index does not name (the index was lost or not yet written) is
kept, taken back when its file is listed, and counts as a picture of a file that is not there until then.

A Pi 3, and the boards that are smaller or not known by name (pi-other: a Pi 1, a Zero, 512 MB; arm-other), make
none (`made_here`, NOT_MEASURED), though they open the new panel too (D179): what making them costs there has not
been measured. A Pi 3's 1 GB is shared with the graphics chip, and the one memory bus with the player that is
playing, and the peaks above were measured on an x86 node only. NXLX_THUMBNAILS=on in the node's environment file
(/etc/nxlx/nxlx.env) switches them on for one of those, to measure that; NXLX_THUMBNAILS=off switches them off on any
node (`switched_on`).

Shaders (D181). A generator (an ISF .fs file: bundled, uploaded or on the media drive) gets a picture too, in the same
queue and by the same one worker, so clips and shaders are made one at a time between them, under the same rules
(transitions, stop, the retries, the bounds of the folder). What makes it is a second mctl-render of its own, started
for the one job and ended after it: headless (EGL surfaceless, no screen, no display device), on Mesa's software GPU
(LIBGL_ALWAYS_SOFTWARE, one rasteriser thread), at the same lowest priority and first for the OOM killer as mpv, with
no real-time priority (its RLIMIT_RTPRIO is 0, so its render thread cannot ask for SCHED_RR). It draws the program
the node writes for the New renderer (translate_native, its passes too) at SHADER_SIZE with TIME held at SHADER_TIME
and every input at its default, over the black carrier, and writes one JPEG of its own picture. The node's output and
its renderer, classic mpv or mctl-render, are only asked whether they show something (screen_quiet: reads, one
connection, a short wait), never told anything, so nothing on any layer changes and no frame of the output waits for
it; neither renderer can build a program without drawing it (D177), which is why a process of
its own is used. Where mctl-render is not built, no shader gets a picture and its pad keeps the plain tile.

Only while the screen shows nothing. A shader's picture is made only while the player says the output is empty (screen_quiet:
nothing loaded and nothing on any source, Source 1 too; any doubt counts as showing), has been for
SHADER_IDLE_SECONDS (an upload's own picture needs no quiet time until it is first stopped or waits), no transition
runs, and the node has SHADER_MEMORY_FLOOR of memory free; a job running when something starts playing is stopped
(its process group killed) within about a quarter of a second when the player answers, up to about 0.85 s when it
is stalled, and done later, and such stops are not failures. Beside a playing 1080p picture on the PC's
software GPU, one run in three dropped 66 frames and each picture took 4.3 to 4.7 s (D181). On a Pi 4 with a 1080p
clip and one effect playing on the New renderer, none dropped (6.3 to 6.5 s a picture), so an uploaded shader's
picture is made at once beside playback where `upload_beside_play` says so (a Pi 4 with 4 processors or more; a Pi 5
and an x86 node once measured): as a clip's, between transitions, stopped by one and done again after it (twice:
then it waits for the quiet screen), and not stopped by a play. Only a shader added through the panel's upload gets
it; a USB copy, the bundled backlog and any other shader keep the quiet-screen gate. NXLX_SHADER_THUMBS=idle in the node's
environment file makes every shader wait for the quiet screen, an upload's too (`shader_idle`);
NXLX_SHADER_THUMBS=always lets them all be made during playback, to measure that (`shader_always`); the memory floor
holds in every case. The bundled shaders are queued once at the panel's start (the server does it), so their pictures
come at the node's first quiet moments; an upload's, on a board not on that list, comes the next time the node shows
nothing. Clip pictures keep their own rule: they are made during playback, between transitions.

A shader's key is a hash of its bytes and SHADER_VERSION, not of its path: a corrected or edited upload gets a new
picture, and a release that changes how the picture is drawn raises SHADER_VERSION, so every shader is drawn again
and its failures are tried again. A shader the software GPU refuses gets no picture for good (until its bytes change).
"""
import hashlib
import json
import os
import resource
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time

THUMB_SIDE = 320                    # the long side at most, in pixels
THUMB_MAX_BYTES = 200 * 1024        # a thumbnail bigger than this is refused (a 1080p or 4K test clip gave about 5 KB)
JPEG_QUALITY = 75
JOB_SECONDS = 15.0                  # one file, then mpv is killed
REST_SECONDS = 0.25                 # between two files
QUIET_SECONDS = 5.0                 # no job starts until transitions have been quiet this long
BUSY_WAIT = 0.25                    # while transitions run: how often to look again
POLL_SECONDS = 0.1                  # while mpv runs: how often to look for a transition or a stop
STOPS_BEFORE_BACK = 2               # a job stopped by transitions this often goes to the back of the queue
MAX_QUEUE = 50                      # files waiting; more are queued by later listings
MAX_SHADER_QUEUE = 100              # shaders waiting, beside them (the library has 46 bundled)
MAX_FILES = 3000
MAX_BYTES = 48 * 1024 * 1024
MAX_FAILED = 5000                   # failures kept; the oldest are forgotten (and so tried once more)
FAILED_VERSION = 3                  # raised by a release that should try every recorded failure again (3: square
                                    # pixels and the second try from the start)
TRIES = 3                           # passing failures of one file while the panel runs
RETRY_WAITS = (30.0, 120.0, 480.0)  # seconds before the next try, after the 1st, 2nd and 3rd passing failure
MAX_RETRY = 2000                    # files with passing failures remembered; the oldest are forgotten
SWEEP_SECONDS = 60.0                # when idle: retries of files that changed or went are forgotten
SAVE_SECONDS = 5.0
SAVE_EVERY = 20
LOG_AGAIN_SECONDS = 3600.0          # a fault that goes on is said again this often
# A still's size from its header, so mpv stays under about 200 MB. Measured peaks with mpv 0.41 (x86-64) at 2, 4 and
# 16 processors, at the budget: PNG gray 40 MP 104 MB, RGB 32 MP 165 MB, RGBA 24 MP 162 MB, 16-bit RGB 8 MP 155 MB,
# JPEG 32 MP 117 MB, GIF 24 MP 159 MB, BMP 19 MP 189 MB; over it, a 16-bit RGBA PNG of 12 MP took 255 MB.
STILL_PIXELS = 40 * 1000 * 1000     # pixels at most
STILL_COST = 96 * 1000 * 1000       # width x height x channels, 16-bit samples counted four times
STILL_HEADER = 1024 * 1024          # how much of a still is read to find its size
INDEX = "index.json"

VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".wmv")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".gif")
SHADER_EXTENSION = ".fs"
SHADER_VERSION = 1                  # raised by a release that draws shader pictures another way: all are drawn again
SHADER_SIZE = (320, 180)            # the picture of a shader, drawn at this size (the screen's usual shape)
SHADER_TIME = 3.0                   # seconds of TIME the picture is drawn at: past a shader's start, and the same each time
SHADER_MAX_BYTES = 64 * 1024        # a shader file bigger than this is not read (the library takes 32 KB)
CONTENT_CACHE = 1000                # shader files whose key is remembered by their size and times
RENDER_FAULTS = 3                   # shader jobs in a row whose mctl-render could not start or draw: no more this run
SHADER_IDLE_SECONDS = 10.0          # a shader's picture starts only once the screen has shown nothing this long
SHADER_WAIT = 1.0                   # while only shaders wait for a quiet screen: how often the player is asked
LOOK_GAP = 2.0                      # a look at the screen longer ago than this counts for nothing: the quiet starts again
SHOWING_EVERY = 0.25                # while a shader's picture is made: how often to ask whether the screen shows something
SHADER_MEMORY_FLOOR = 400 * 1024 * 1024     # MemAvailable needed to start one (a job peaked at 183 to 189 MB)
OFF_WORDS = ("0", "off", "no", "false")
ON_WORDS = ("1", "on", "yes", "true")


def switched_on(env=None):
    """False when the node's environment says NXLX_THUMBNAILS=off (or 0, no, false); on by default."""
    env = os.environ if env is None else env
    return str(env.get("NXLX_THUMBNAILS", "on")).strip().lower() not in OFF_WORDS


def shader_always(env=None):
    """True when NXLX_SHADER_THUMBS=always: shader pictures are made during playback too (to measure it; off by
    default, D181)."""
    env = os.environ if env is None else env
    return str(env.get("NXLX_SHADER_THUMBS", "")).strip().lower() == "always"


def shader_idle(env=None):
    """True when NXLX_SHADER_THUMBS=idle: every shader's picture waits for a quiet screen, an upload's too (D181)."""
    env = os.environ if env is None else env
    return str(env.get("NXLX_SHADER_THUMBS", "")).strip().lower() == "idle"


# Board kinds where an upload's picture beside playback was measured safe, by exact kind (as shaderlive.AUTO_BOARDS):
# a number measured on one chip. A Pi 5 or an x86 node is added here, one line, once it is measured.
BESIDE_PLAY_KINDS = (
    "pi4",                                  # Pi 4 Model B 4 GB, 1080p movie and one effect, New renderer (D181)
)
BESIDE_PLAY_CPUS = 4                        # processors at least
BESIDE_STOPS = 2                            # transition stops of one upload's job; then it waits for the quiet screen


def _cpus():
    try:
        return len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        return os.cpu_count() or 1


def upload_beside_play(board_kind, env=None, cpus=None):
    """Whether an uploaded shader's picture is made at once beside playback (D181): on the boards of BESIDE_PLAY_KINDS
    (a Pi 4 for now) with BESIDE_PLAY_CPUS processors or more, unless NXLX_SHADER_THUMBS=idle. Measured on a Pi 4 with
    a 1080p clip and one effect playing on the New renderer: no frame dropped. A Pi 5 and an x86 node keep the
    quiet-screen rule until measured; the bundled backlog and any other shader keep it everywhere."""
    if shader_idle(env):
        return False
    cpus = _cpus() if cpus is None else cpus
    return board_kind in BESIDE_PLAY_KINDS and (cpus or 0) >= BESIDE_PLAY_CPUS


def memory_available():
    """MemAvailable of /proc/meminfo in bytes, or None where it cannot be read."""
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return None


QUESTION_SECONDS = 0.5              # the gate's question to the player waits this long at most
ABSENT = ("property unavailable", "property not found")     # nothing loaded; a classic mpv has no layers


def screen_quiet(batch, wait=QUESTION_SECONDS):
    """True only when the player says, in one connection (`batch(commands, wait=)`, as Ipc.batch) and within `wait`
    seconds, that nothing is on the screen: it answers its pid, has no file loaded and is idle, no source of the
    renderer plays (`mctl-sources`) and no generator (or slot of an unknown kind) is drawn in any source, Source 1 too (`mctl-shaders`: a shader
    put up before a restart of the panel is known to the renderer only). Any error, a missing answer or anything not
    understood is False, so a player that is stalled or cannot be reached counts as showing. An effect over an empty
    source (a "filter") draws nothing of its own and is not counted; a logo or other graphic over the empty screen is not asked
    about."""
    try:
        got = batch([("get_property", "pid"), ("get_property", "path"), ("get_property", "idle-active"),
                     ("get_property", "mctl-sources"), ("get_property", "mctl-shaders")], wait=wait)
    except Exception:
        return False
    if not isinstance(got, list) or len(got) != 5:
        return False
    try:
        (pid_ok, pid), (path_ok, path), (idle_ok, idle), (src_ok, rows), (sh_ok, shaders) = got
    except (TypeError, ValueError):
        return False
    if not pid_ok or not isinstance(pid, int) or isinstance(pid, bool):
        return False
    if (path_ok and path) or (not path_ok and path not in ABSENT):
        return False
    if not idle_ok or idle is not True:
        return False
    if src_ok:
        if not isinstance(rows, list) or any(not isinstance(r, dict) or r.get("idle") is not True for r in rows):
            return False
    elif rows != "property not found":
        return False
    if sh_ok:
        if not isinstance(shaders, list):
            return False
        for r in shaders:
            if not isinstance(r, dict):
                return False
            if r.get("kind") != "filter" and r.get("state") not in (None, "", "off"):
                return False                    # a generator, or a slot of a kind not known here
    elif shaders != "property not found":
        return False
    return True


NOT_MEASURED = ("pi3", "pi-other", "arm-other")


def made_here(board_kind, env=None):
    """Whether this node makes thumbnails: on by default, off where switched off; on the boards of NOT_MEASURED only
    where the environment says NXLX_THUMBNAILS=on (D179: the cost there is not measured yet)."""
    env = os.environ if env is None else env
    if board_kind in NOT_MEASURED:
        return str(env.get("NXLX_THUMBNAILS", "")).strip().lower() in ON_WORDS
    return switched_on(env)


def wanted(name):
    """True for a clip or a still (a sound has no picture)."""
    return isinstance(name, str) and name.lower().endswith(VIDEO_EXTENSIONS + IMAGE_EXTENSIONS)


def is_shader(name):
    """True for a shader file (a generator of the shader library)."""
    return isinstance(name, str) and name.lower().endswith(SHADER_EXTENSION)


def shader_key(data):
    """The cache name of a shader's picture: its bytes and SHADER_VERSION, wherever the file is."""
    return hashlib.sha256(b"shader\0%d\0" % SHADER_VERSION + data).hexdigest()[:32]


def read_shader(path):
    """A shader file's bytes (a link is never followed). Raises OSError, also for a file over SHADER_MAX_BYTES."""
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "rb") as f:
        data = f.read(SHADER_MAX_BYTES + 1)
    if len(data) > SHADER_MAX_BYTES:
        raise OSError("the shader file is too large")
    return data


def key_of(path, st):
    """The cache name of a file as it is now: a new one when the file is replaced, moved or changed. The inode is
    left out: exFAT and FAT drives give new inode numbers at each mount."""
    raw = "%s\0%d\0%d" % (path, st.st_size, st.st_mtime_ns)
    return hashlib.sha256(raw.encode("utf-8", "surrogateescape")).hexdigest()[:32]


def _is_key(name):
    return len(name) == 32 and all(c in "0123456789abcdef" for c in name)


def _jpeg_frame(data):
    """(width, height, components, bits) from a JPEG's frame header, else None. Nothing is decoded."""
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
            if i + 10 > n:
                return None
            return (int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big"),
                    data[i + 9], data[i + 4])
        i += 2 + length
    return None


def jpeg_size(data):
    """(width, height) from a JPEG's frame header, else None."""
    frame = _jpeg_frame(data)
    return frame[:2] if frame else None


PNG_CHANNELS = {0: 1, 2: 3, 3: 4, 4: 2, 6: 4}     # gray, RGB, palette (drawn as RGBA), gray and alpha, RGBA


def image_info(data):
    """(width, height, channels, bits per sample) of a PNG, JPEG, GIF or BMP from its header (whatever its name
    says), else None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 26 and data[12:16] == b"IHDR":
        if data[25] not in PNG_CHANNELS:
            return None
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big"), PNG_CHANNELS[data[25]], data[24]
    if data[:6] in (b"GIF87a", b"GIF89a") and len(data) >= 10:
        return int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little"), 4, 8
    if data.startswith(b"BM") and len(data) >= 26:
        # a BMP counts as five channels: mpv needed more for one than for a PNG of the same size
        if int.from_bytes(data[14:18], "little") == 12:         # the old OS/2 header: 16-bit sides
            return int.from_bytes(data[18:20], "little"), int.from_bytes(data[20:22], "little"), 5, 8
        return (abs(int.from_bytes(data[18:22], "little", signed=True)), abs(int.from_bytes(data[22:26], "little", signed=True)), 5, 8)
    return _jpeg_frame(data)


def image_size(data):
    info = image_info(data)
    return info[:2] if info else None


def still_refusal(info):
    """Why a still with this header gets no picture, or None when it is within the budget."""
    if info is None:
        return "a still of unknown size"
    w, h, channels, bits = info
    if w < 1 or h < 1:
        return "a still of no size"
    cost = w * h * channels * (4 if bits > 8 else 1)
    if w * h > STILL_PIXELS or cost > STILL_COST:
        return "a still too large (%d x %d)" % (w, h)
    return None


try:                                    # prctl, looked up here: nothing is imported in the child after the fork
    import ctypes
    _PRCTL = ctypes.CDLL(None).prctl
except (ImportError, OSError, AttributeError):
    _PRCTL = None
PR_SET_PDEATHSIG = 1


def _child_setup():
    """In mpv's process, before it starts: killed if the panel goes (so no mpv is left behind), the lowest CPU
    priority, and first for the out-of-memory killer, so a file that makes the decoder ask for too much costs this
    job and nothing else."""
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


def _render_child_setup():
    """As _child_setup, for the mctl-render that draws a shader's picture, and no real-time priority at all: its
    render thread asks for SCHED_RR where the limit allows it, and this one must never run before the output."""
    _child_setup()
    try:
        os.setsid()                     # a process group of its own, so a stop kills all of it (_kill)
    except OSError:
        pass
    try:
        resource.setrlimit(resource.RLIMIT_RTPRIO, (0, 0))
    except (OSError, ValueError):
        pass


# The environment of that mctl-render: Mesa's software GPU with one rasteriser thread, no shader cache on disk, and the
# job's own folder as HOME. The web service is not allowed the display devices anyway (install/nxlx-web.service).
RENDER_ENV = {"PATH": "/usr/bin:/bin", "MALLOC_ARENA_MAX": "2", "LIBGL_ALWAYS_SOFTWARE": "1", "LP_NUM_THREADS": "1",
              "MESA_SHADER_CACHE_DISABLE": "true", "MESA_GLSL_CACHE_DISABLE": "true"}


class _Halt(Exception):
    """A shader job ends early: `why` is the runner's word for it."""

    def __init__(self, why):
        Exception.__init__(self, why)
        self.why = why


# Fit the stored frame first (cheap), make its pixels square (sar is 1 when the file says nothing), then fit again,
# so the display size the image output writes is within THUMB_SIDE x THUMB_SIDE.
GRAPH = ("scale={s}:{s}:force_original_aspect_ratio=decrease,scale=iw*sar:ih,setsar=1,"
         "scale={s}:{s}:force_original_aspect_ratio=decrease").format(s=THUMB_SIDE)


def mpv_args(mpv_bin, path, outdir, start=True):
    """mpv's arguments for one thumbnail: a list, never a shell; no configuration, scripts or playlists; one decoding
    thread and one filter thread (the filter graph's threads otherwise follow the number of processors, and so does
    its memory); the path after --. A clip starts a tenth of the way in, or at its start when `start` is False."""
    args = [mpv_bin, "--no-config", "--really-quiet", "--no-terminal", "--no-audio", "--ao=null", "--hwdec=no",
            "--vd-lavc-threads=1", "--hr-seek=no", "--load-scripts=no", "--ytdl=no", "--osc=no",
            "--load-unsafe-playlists=no", "--access-references=no", "--sub-auto=no", "--audio-file-auto=no",
            "--frames=1",
            "--vf=lavfi=graph=[%s]:o=[threads=1]" % GRAPH,
            "--vo=image", "--vo-image-format=jpg", "--vo-image-jpeg-quality=%d" % JPEG_QUALITY,
            "--vo-image-outdir=" + outdir]
    if start and path.lower().endswith(VIDEO_EXTENSIONS):
        args.append("--start=10%")      # past a fade from black at the start, on the keyframe before it (no hr-seek)
    return args + ["--", path]


def _kill(child):
    """Kill a job's program: its whole process group when it leads one of its own (a shader's mctl-render), else it."""
    try:
        if os.getpgid(child.pid) == child.pid:
            os.killpg(child.pid, signal.SIGKILL)
            return
    except OSError:
        pass
    try:
        child.kill()
    except OSError:
        pass


def _readable(path, key, key_now=key_of):
    """True when the file is there as it was queued (same key) and its first byte can be read."""
    try:
        st = os.stat(path)
        if key_now(path, st) != key:
            return False
        with open(path, "rb") as f:
            f.read(1)
        return True
    except OSError:
        return False


def _there(path, key, key_now=key_of):
    """True when the file of a picture is there as it was (False when it is gone or changed; True when it cannot
    be told, so a picture is never removed for room on a doubt)."""
    try:
        return key_now(path, os.stat(path)) == key
    except FileNotFoundError:
        return False
    except OSError:
        return True


def _unlink(paths):
    for p in paths:
        try:
            os.unlink(p)
        except OSError:
            pass


# What one job came to (_make): its picture is made; no picture for good; try again later; done again (a
# transition began); dropped (the panel stops, or the cache is full of pictures of files that are there).
MADE, FAILED, PASSING, AGAIN, DROPPED = "made", "failed", "passing", "again", "dropped"


class Thumbs:
    """The thumbnail cache and its one worker. `run(args, timeout)` runs mpv (tests give their own) and answers "ok",
    "failed" (mpv's error), "timeout", "stopped", "again" (a transition began) or "error" (mpv could not start); True
    and False stand for "ok" and "failed". `busy()` is True while a transition runs. Shaders get pictures when
    `render_bin` is an mctl-render that can be run, or `render` stands in for it (tests): `render(program, out,
    timeout)` draws the program file into the JPEG `out` and answers as `run` does, or ("failed", the GPU's words).
    `showing()` is True while the screen shows something: no shader picture is made then unless `always`, or it is an
    upload's and `beside_play` (upload_beside_play: the boards where that was measured safe);
    `memory()` answers the bytes free (None: not known), and none starts under SHADER_MEMORY_FLOOR."""

    def __init__(self, folder, mpv_bin="mpv", enabled=True, busy=None, run=None, log=None, clock=time.monotonic,
                 rest=REST_SECONDS, max_files=MAX_FILES, max_bytes=MAX_BYTES, quiet=QUIET_SECONDS, render_bin=None,
                 render=None, showing=None, always=False, memory=memory_available, idle_quiet=None, beside_play=False):
        self.folder = folder
        self.showing = showing or (lambda: False)
        self.always = bool(always)
        self.beside_play = bool(beside_play)
        self._beside = set()                # keys of uploaded shaders whose pictures are made beside playback
        self._job_beside = False            # the job running now is one of those: a play does not stop it
        self.memory = memory or (lambda: None)
        self.idle_quiet = SHADER_IDLE_SECONDS if idle_quiet is None else idle_quiet
        self._looked_at = 0.0               # when the screen was last asked about
        self._quiet_since = None            # when the screen was first seen quiet since it last showed something (or
                                            # since the start, which counts as showing: the first quiet comes later)
        self._showing_asked = 0.0           # when showing() was last asked while a shader's picture was made
        self.mpv_bin = mpv_bin
        self.enabled = bool(enabled)
        self.busy = busy or (lambda: False)
        self._run_fn = run or self._run_mpv
        self.render_bin = render_bin
        self._render_fn = render or self._run_render
        self.shaders = self.enabled and (render is not None or bool(
            render_bin and os.path.isfile(render_bin) and os.access(render_bin, os.X_OK)))
        self._content = {}              # shader path -> ((size, mtime, ctime, inode), key): its bytes are read once
        self._making_shaders = self.shaders     # False after RENDER_FAULTS shaders in a row could not be drawn at all
        self._faulted = set()           # keys of the shaders whose jobs failed so, since the last picture made
        self._faults = {}               # key -> jobs of that shader whose mctl-render could not start or draw
        self.log = log or (lambda line: None)
        self.clock = clock
        self.rest = rest
        self.quiet = quiet
        self.max_files = max_files
        self.max_bytes = max_bytes
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._save_lock = threading.Lock()  # one index write at a time, outside _lock
        self._queue = []                # [(path, key)], oldest first
        self._queued = set()            # keys in the queue
        self._ready = {}                # key -> path, pictures on disk
        self._sizes = {}                # key -> bytes, of every picture on disk (in _ready or _orphans)
        self._made_at = {}              # key -> when it was made (time.time), for the oldest first
        self._orphans = set()           # pictures on disk the index did not name, until claimed
        self._by_path = {}              # path -> key of its picture on disk
        self._failed = {}               # key -> path: no picture for good (kept in the index)
        self._retry = {}                # key -> [passing failures, not before (clock), path]: in memory only
        self._stops = {}                # key -> times a transition stopped its job
        self._thread = None
        self._stop = False
        self._final = False             # stop() was called: nothing starts the worker again
        self._child = None              # the mpv working now, for stop()
        self._working = None            # the key being made
        self._working_path = None       # the file of the job running now
        self._uploads = set()           # keys of uploads' pictures: first in the queue, a shader's with no quiet time
        self._busy_at = None            # the last time (time.monotonic) a transition was seen running
        self._roomless_until = None     # (clock) full of pictures of files that are there: no room looked for till then
        self._swept = clock()
        self._dirty = 0                 # changes not yet in the index
        self._saved_at = clock()
        self._said = {}                 # a fault's kind -> when it was last said
        self._index_down = False        # the last index write failed
        if self.enabled:
            self._load()

    # --- saying a fault once ---------------------------------------------------------------------------------------
    def _say_once(self, kind, line):
        """Say a fault of this kind once, and again only after LOG_AGAIN_SECONDS."""
        now = time.monotonic()
        last = self._said.get(kind)
        if last is not None and now - last < LOG_AGAIN_SECONDS:
            return
        if len(self._said) > 100:
            self._said.clear()
        self._said[kind] = now
        self.log(line)

    # --- the folder ------------------------------------------------------------------------------------------------
    def _ensure(self):
        os.makedirs(self.folder, mode=0o750, exist_ok=True)
        if os.path.islink(self.folder) or not os.path.isdir(self.folder):
            raise OSError("the thumbnail folder is not a plain folder")

    def _load(self):
        """The index from disk: what exists and what failed. A picture the index does not name is kept as an orphan
        (claimed by its key when its file is listed); anything else in the folder (a job's folder left by a power
        cut, a temporary index) is removed. A missing, empty or broken index loses no picture. Failures recorded
        under another FAILED_VERSION are not carried."""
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
        data = data if isinstance(data, dict) else {}
        ready = data.get("ready") if isinstance(data.get("ready"), dict) else {}
        failed = data.get("failed") if isinstance(data.get("failed"), dict) else {}
        if data.get("failed_version") != FAILED_VERSION:
            failed = {}
        for key, path in failed.items():
            if isinstance(path, str) and _is_key(key):
                self._failed[key] = path
        for name in names:
            where = os.path.join(self.folder, name)
            stem, ext = os.path.splitext(name)
            if name == INDEX:
                continue
            if ext == ".jpg" and _is_key(stem) and not os.path.islink(where):
                try:
                    st = os.stat(where)
                except OSError:
                    continue
                self._sizes[stem] = st.st_size
                self._made_at[stem] = st.st_mtime
                path = ready.get(stem)
                if isinstance(path, str):
                    self._ready[stem] = path
                    self._by_path[path] = stem
                else:
                    self._orphans.add(stem)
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
            body = json.dumps({"ready": dict(self._ready), "failed": dict(self._failed), "failed_version": FAILED_VERSION},
                              separators=(",", ":"))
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
                if self._index_down:
                    self._index_down = False
                    self._said.pop("index", None)
                    self.log("thumbnails: the index is written again")
                return True
            except OSError as e:
                self._index_down = True
                self._say_once("index", "thumbnails: the index could not be written: %s" % e)
                with self._lock:
                    self._dirty += dirty          # tried again at the next turn
                return False

    def _drop(self, key):
        """(under the lock) Forget one picture; answers the file to remove once the lock is let go."""
        path = self._ready.pop(key, None)
        self._orphans.discard(key)
        self._sizes.pop(key, None)
        self._made_at.pop(key, None)
        if path is not None and self._by_path.get(path) == key:
            del self._by_path[path]
        self._changed()
        return os.path.join(self.folder, key + ".jpg")

    def _full_now(self, extra=0):
        """(under the lock) True when `extra` more pictures would pass a bound."""
        count = len(self._ready) + len(self._orphans) + extra
        return count > self.max_files or sum(self._sizes.values()) + (THUMB_MAX_BYTES if extra else 0) > self.max_bytes

    def _roomless(self):
        """(under the lock) True while the cache is known to be full of pictures of files that are there."""
        return self._roomless_until is not None and self.clock() < self._roomless_until

    # --- what the panel asks ---------------------------------------------------------------------------------------
    def _key_now(self, path, st):
        """The key of the file as it is now: for a clip or a still its path, size and time (key_of); for a shader its
        bytes (read again only when its size or times changed). Raises OSError. Never under the lock."""
        if not is_shader(path):
            return key_of(path, st)
        stamp = (st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_ino)
        with self._lock:
            hit = self._content.get(path)
        if hit is not None and hit[0] == stamp:
            return hit[1]
        key = shader_key(read_shader(path))
        with self._lock:
            if len(self._content) >= CONTENT_CACHE:
                self._content.clear()
            self._content[path] = (stamp, key)
        return key

    def upload(self, path, beside=True):
        """An upload's picture (D181): asked for at the front of the queue, ahead of every picture that waits, and an
        uploaded shader's starts without the quiet time (the empty screen, the memory floor and the stop on play
        still hold). With `beside_play` an uploaded shader's is made as a clip's is: during playback, between
        transitions (never during one or in the `quiet` seconds after it, stopped when one begins and done again
        after it), one job at a time and over the memory floor; a play neither holds it nor stops it.
        Answers "made", "making" (it starts as soon as the job running now ends, or the transition), "pending" (a
        shader while the screen shows something, a transition runs or memory is short; with `beside_play`, only
        memory) or None (no picture: not made here, failed for good or waiting for its next try). Asks the player
        once, with its short wait (not with `beside_play`). `beside` False (a USB copy) keeps the quiet-screen rule for
        it on every board."""
        beside = bool(beside) and self.beside_play
        key = self.token(path, front=True, beside=beside)
        if key is not None:
            return "made"
        try:
            key = self._key_now(path, os.stat(path))    # the new bytes' key (read once, then from the cache)
        except OSError:
            return None
        with self._lock:
            working = self._working == key
            queued = working or key in self._queued
            if working and beside and is_shader(path):  # these very bytes are being drawn already: now as an
                self._mark_upload(key, path, True)      # upload's, so a play does not stop it
                self._job_beside = True
        if not queued:
            return None
        if not is_shader(path):
            return "making"                     # clips and stills are made during playback, between transitions
        if not self.always and not beside:
            try:
                shown = self.showing()
            except Exception:
                shown = True                    # in doubt: as showing
            if shown:                           # it waits for the screen: then the quiet time holds for it too
                with self._lock:
                    for p, k in self._queue:
                        if p == path:
                            self._uploads.discard(k)
                return "pending"
            try:
                if self.busy():
                    return "pending"
            except Exception:
                return "pending"
        try:
            free = self.memory()
        except Exception:
            free = None
        return "pending" if free is not None and free < SHADER_MEMORY_FLOOR else "making"

    def token(self, path, front=False, beside=False):
        """The key of the picture of the file at `path` (a real path the caller checked) if it is made, else None,
        and then it is queued unless the cache was stopped, it failed for good, waits for its next try, the queue is long or the cache is
        known to be full of pictures of files that are there. Never waits for mpv, and nothing is read or written on
        disk under the lock."""
        if not self.enabled or not (wanted(path) or (self.shaders and is_shader(path))):
            return None
        try:
            key = self._key_now(path, os.stat(path))
        except OSError:
            return None
        gone = []
        with self._lock:
            if key in self._ready:
                return key
            if key in self._orphans:                # a picture the index had lost: its file is back
                self._orphans.discard(key)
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
                    self._roomless_until = None
                    self._wake.notify()
                retry = self._retry.get(key)
                waiting = retry is not None and (retry[0] >= TRIES or self.clock() < retry[1])
                if front and key in self._queued and key != self._working:     # asked for already: to the front
                    for i, (p, k) in enumerate(self._queue):
                        if k == key:
                            self._queue.insert(0, self._queue.pop(i))
                            break
                    self._mark_upload(key, path, beside)
                    self._wake.notify()
                elif not (self._final or key in self._failed or key in self._queued or key == self._working or waiting
                          or (is_shader(path) and not self._making_shaders)
                          or (not front and self._queue_full(path)) or (self._roomless() and self._full_now(1))):
                    if front:                       # an upload: ahead of every picture that waits
                        self._queue.insert(0, (path, key))
                        self._mark_upload(key, path, beside)
                    else:
                        self._queue.append((path, key))
                    self._queued.add(key)
                    self._start()
                    self._wake.notify()
        _unlink(gone)
        return answer

    def gave_up(self, path):
        """True when no picture of the file at `path` comes soon: it failed for good, or it waits for a later try
        (D181). A list says so (`thumb_failed`), so the panel stops looking for it."""
        try:
            key = self._key_now(path, os.stat(path))
        except Exception:
            return False
        with self._lock:
            if key in self._failed:
                return True
            retry = self._retry.get(key)
            return retry is not None and key not in self._queued and key != self._working

    def _mark_upload(self, key, path, beside=False):
        """(under the lock) The picture of an upload: its shader needs no quiet time, and with `beside` (a panel
        upload on a `beside_play` board) it is made beside playback (marked here, before the worker can take it, so it
        never starts as another's)."""
        if len(self._uploads) >= MAX_SHADER_QUEUE:
            self._uploads.clear()
        self._uploads.add(key)
        if beside and self.beside_play and is_shader(path):
            if len(self._beside) >= MAX_SHADER_QUEUE:
                self._beside.clear()
            self._beside.add(key)

    def _queue_full(self, path):
        """(under the lock) True when the queue holds as many of this file's kind as it takes: MAX_QUEUE clips and
        stills, MAX_SHADER_QUEUE shaders, so shaders that wait for a quiet screen never keep a clip out."""
        shader = is_shader(path)
        waiting = sum(1 for p, _k in self._queue if is_shader(p) == shader)
        return waiting >= (MAX_SHADER_QUEUE if shader else MAX_QUEUE)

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
        """The file at `path` was deleted or renamed by the panel: its picture goes now, and a job of it waiting or
        running loses an upload's pass beside playback (a later file of the same bytes is an upload of its own)."""
        gone = []
        with self._lock:
            for p, k in self._queue:
                if p == path:
                    self._beside.discard(k)
            if self._working_path == path and self._working is not None:
                self._beside.discard(self._working)
                self._job_beside = False        # a play stops it again
            key = self._by_path.get(path)
            if key is not None:
                gone.append(self._drop(key))
                self._roomless_until = None
                self._start()
                self._wake.notify()
        _unlink(gone)

    # --- the worker ------------------------------------------------------------------------------------------------
    def _start(self):
        """(under the lock) The worker, unless it runs or the cache was stopped for good."""
        if self.enabled and not self._final and (self._thread is None or not self._thread.is_alive()):
            self._stop = False
            self._thread = threading.Thread(target=self._work, name="thumbnails", daemon=True)
            self._thread.start()

    def stop(self, timeout=10.0):
        """End the worker (and the mpv it runs) for good, then write the index. True when it ended."""
        with self._lock:
            self._stop = True
            self._final = True
            self._wake.notify_all()
            child = self._child
        if child is not None:
            _kill(child)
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

    def _transitions(self):
        """True while a transition runs or ran less than `quiet` seconds ago (a fault of busy() counts as one)."""
        try:
            busy = bool(self.busy())
        except Exception as e:
            self._say_once("busy", "thumbnails: could not tell whether a transition runs: %s" % e)
            busy = True
        now = time.monotonic()
        if busy:
            self._busy_at = now
        return busy or (self._busy_at is not None and now - self._busy_at < self.quiet)

    def _screen_showing(self):
        """True when the screen shows something now (a fault of showing() counts as showing)."""
        try:
            shown = bool(self.showing())
        except Exception as e:
            self._say_once("showing", "thumbnails: could not tell whether the screen shows something: %s" % e)
            shown = True
        now = time.monotonic()
        if shown:
            self._quiet_since = None
        elif self._quiet_since is None or now - self._looked_at > LOOK_GAP:
            self._quiet_since = now             # nobody looked for a while: what came between is not known
        self._looked_at = now
        return shown

    def _shader_gate(self):
        """Which shaders' pictures may start: "all" when the screen has shown nothing for `idle_quiet` (or
        `always`), "uploads" when it shows nothing now but not yet for that long (an upload's own picture needs no
        quiet time), None when none may; and only with SHADER_MEMORY_FLOOR free (or that is not known)."""
        gate = "all"
        if not self.always:
            if self._screen_showing():
                return None
            if time.monotonic() - self._quiet_since < self.idle_quiet:
                gate = "uploads"                # the quiet time counts from the first look that saw it quiet
        return gate if self._memory_ok() else None

    def _memory_ok(self):
        """True with SHADER_MEMORY_FLOOR free (or when that is not known); said once while it waits."""
        try:
            free = self.memory()
        except Exception:
            free = None
        if free is not None and free < SHADER_MEMORY_FLOOR:
            self._say_once("memory", "thumbnails: %d MB free, under the %d MB a shader's picture needs: it waits"
                           % (free // (1024 * 1024), SHADER_MEMORY_FLOOR // (1024 * 1024)))
            return False
        return True

    def _work(self):
        while True:
            try:
                if self._turn():
                    return
            except Exception as e:              # a fault of this code: said once, and the worker goes on
                self._say_once("worker:%s:%s" % (type(e).__name__, str(e)[:80]), "thumbnails: %s" % e)
                with self._lock:
                    if self._working is not None:   # the job it was on can be queued again
                        self._queued.discard(self._working)
                        self._working = self._working_path = None
                    self._job_beside = False
                    if self._stop:
                        return
                    self._wake.wait(1.0)

    def _turn(self):
        """One turn of the worker; True when it should end."""
        with self._lock:
            if self._stop:
                return True
            if not self._queue and self.clock() - self._swept < SWEEP_SECONDS:     # (a sweep that is due: at once,
                self._wake.wait(SAVE_SECONDS if self._dirty else SWEEP_SECONDS)     # not after a wait a wake missed)
                if self._stop:
                    return True
            waiting = bool(self._queue)
        if not waiting:
            if self.clock() - self._swept >= SWEEP_SECONDS:
                self.sweep_now()
            self._save_maybe()
            return False
        if self._transitions():                 # a transition runs, or ran a moment ago: nothing starts
            with self._lock:
                self._wake.wait(BUSY_WAIT)
            return False
        with self._lock:
            if self._stop or not self._queue:
                return False
            shaders_waiting = self._making_shaders and any(is_shader(p) for p, _k in self._queue)
            beside_waiting = shaders_waiting and any(k in self._beside for p, k in self._queue if is_shader(p))
        gate = self._shader_gate() if shaders_waiting else None     # (asked outside the lock: it asks the player)
        # an upload's shader beside playback (beside_play): the memory floor only, as the transitions were looked at
        beside = beside_waiting and (gate is not None or self._memory_ok())
        with self._lock:
            if self._stop or not self._queue:
                return False
            pick = next((i for i, (p, k) in enumerate(self._queue)
                         if not is_shader(p) or (self._making_shaders and (gate == "all" or (gate == "uploads" and k in self._uploads)
                                                                           or (beside and k in self._beside)))), None)
            if pick is None:                    # only shaders wait, and the screen shows something: asked again later
                self._wake.wait(SHADER_WAIT)
                return False
            path, key = self._queue.pop(pick)
            self._working, self._working_path = key, path
            self._job_beside = is_shader(path) and key in self._beside
        try:
            outcome, size, why = self._make(path, key)
        except Exception as e:                  # passing, the worker goes on
            self._say_once("make:%s" % type(e).__name__, "thumbnails: %s: %s" % (os.path.basename(path), e))
            outcome, size, why = PASSING, 0, ""
        with self._lock:
            self._working = self._working_path = None
            self._job_beside = False
            self._queued.discard(key)
            self._uploads.discard(key)          # stopped once (or done): from now on the quiet time holds for it too
            gone = self._settle(path, key, outcome, size)
            # beside playback: stopped by a transition, done again after it, BESIDE_STOPS times at most; then it waits
            # for the quiet screen, so transitions closer than a picture's time do not start and kill it all show long
            if outcome != AGAIN or self._stops.get(key, 0) >= BESIDE_STOPS:
                self._beside.discard(key)
        if outcome == FAILED:
            self.log("thumbnails: no picture of %s: %s" % (os.path.basename(path), why))
        _unlink(gone)
        self._save_maybe()
        if self.rest:
            with self._lock:
                if not self._stop:
                    self._wake.wait(self.rest)
        return False

    def _settle(self, path, key, outcome, size):
        """(under the lock) What a job came to, in the dictionaries; answers the files to remove."""
        gone = []
        if outcome == MADE:
            old = self._by_path.get(path)
            if old is not None and old != key:
                gone.append(self._drop(old))
            self._orphans.discard(key)
            self._ready[key] = path
            self._sizes[key] = size
            self._made_at[key] = time.time()
            self._by_path[path] = key
            self._retry.pop(key, None)
            self._stops.pop(key, None)
            self._changed()
        elif outcome == FAILED:
            self._failed[key] = path
            while len(self._failed) > MAX_FAILED:
                del self._failed[next(iter(self._failed))]
            self._retry.pop(key, None)
            self._stops.pop(key, None)
            self._changed()
        elif outcome == PASSING:
            retry = self._retry.pop(key, None) or [0, 0.0, path]
            retry[0] += 1
            retry[1] = self.clock() + RETRY_WAITS[min(retry[0], len(RETRY_WAITS)) - 1]
            self._retry[key] = retry                # (last in the order: the oldest go first)
            while len(self._retry) > MAX_RETRY:
                del self._retry[next(iter(self._retry))]
        elif outcome == AGAIN and not self._stop and key not in self._queued:
            stops = self._stops.get(key, 0) + 1
            self._stops[key] = stops
            while len(self._stops) > MAX_QUEUE * 4:
                del self._stops[next(iter(self._stops))]
            if stops >= STOPS_BEFORE_BACK:
                self._queue.append((path, key))     # stopped again and again: the others go first
            else:
                self._queue.insert(0, (path, key))
            self._queued.add(key)
        return gone

    def _make_room(self, key):
        """Room for one picture more: pictures of files that are not there (or changed) go, oldest first, until it
        fits. Files are looked at outside the lock. True when it fits."""
        with self._lock:
            if not self._full_now(1):
                return True
            if self._roomless():
                return False
            rows = [(self._made_at.get(k, 0.0), k, p) for k, p in self._ready.items() if k != key]
            rows += [(self._made_at.get(k, 0.0), k, None) for k in self._orphans]
        rows.sort()
        files = []
        fits = False
        for _when, k, p in rows:
            if p is not None and _there(p, k, self._key_now):
                continue                            # a picture of a file that is there is never removed for room
            with self._lock:
                if k in self._ready or k in self._orphans:
                    files.append(self._drop(k))
                fits = not self._full_now(1)
            if fits:
                break
        _unlink(files)
        if not fits:
            with self._lock:
                self._roomless_until = self.clock() + SWEEP_SECONDS
        return fits

    def _make(self, path, key):
        """Make one picture (nothing under the lock). Answers (outcome, bytes, why it failed for good)."""
        if not _readable(path, key, self._key_now):     # gone, changed, a drive pulled: a later listing says what it is now
            return PASSING, 0, ""
        with self._lock:
            if self._stop:
                return DROPPED, 0, ""
        if not self._make_room(key):
            return DROPPED, 0, ""                   # full of pictures of files that are there: the plain tile
        if path.lower().endswith(IMAGE_EXTENSIONS):
            try:
                with open(path, "rb") as f:
                    head = f.read(STILL_HEADER)
            except OSError:
                return PASSING, 0, ""
            refused = still_refusal(image_info(head))
            if refused:
                return FAILED, 0, refused
        try:
            self._ensure()
            work = tempfile.mkdtemp(prefix=".work-", dir=self.folder)
        except OSError as e:
            self._say_once("folder", "thumbnails: the folder cannot be written: %s" % e)
            return PASSING, 0, ""
        try:
            data = self._make_shader(path, key, work) if is_shader(path) else self._make_clip(path, key, work)
            if not isinstance(data, bytes):
                return data
            try:
                tmp = os.path.join(work, "thumb.jpg")
                with open(tmp, "wb") as f:
                    f.write(data)
                os.chmod(tmp, 0o640)
                os.replace(tmp, os.path.join(self.folder, key + ".jpg"))
            except OSError as e:                    # full or read-only: passing
                self._say_once("folder", "thumbnails: the folder cannot be written: %s" % e)
                return PASSING, 0, ""
            return MADE, len(data), ""
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _make_clip(self, path, key, work):
        """The JPEG of a clip or a still (bytes), or what the job came to (outcome, bytes, why)."""
        # a clip a tenth of the way in, then from its start when that gave no picture; a still once
        starts = (True, False) if path.lower().endswith(VIDEO_EXTENSIONS) else (False,)
        outcome = (PASSING, 0, "")
        for start in starts:
            for name in os.listdir(work):       # what the first try left
                _unlink([os.path.join(work, name)])
            ran = self._run_fn(mpv_args(self.mpv_bin, path, work, start=start), JOB_SECONDS)
            ran = {True: "ok", False: "failed"}.get(ran, ran)
            if ran == "stopped":
                return DROPPED, 0, ""
            if ran == "again":
                return AGAIN, 0, ""
            if ran == "failed":
                if not _readable(path, key, self._key_now):
                    return PASSING, 0, ""
                outcome = (FAILED, 0, "mpv could not read it")
                continue
            if ran != "ok":                     # out of time, could not start
                return PASSING, 0, ""
            data = self._result(work)
            if data is not None:
                return data
            outcome = (FAILED, 0, "mpv wrote no small JPEG")
        return outcome

    def _make_shader(self, path, key, work):
        """The JPEG of a shader (bytes), or what the job came to (outcome, bytes, why). The program file is the one
        the node writes for the New renderer, at SHADER_SIZE, every input at its default, TIME held at SHADER_TIME."""
        from . import shaders as shaders_mod       # here: the shader library imports much that a clip never needs
        try:
            data = read_shader(path)
        except OSError:
            return PASSING, 0, ""
        if shader_key(data) != key:                 # changed since it was queued: a later listing queues it again
            return PASSING, 0, ""
        try:
            parsed = shaders_mod.parse(data, passes=True)
            text = shaders_mod.translate_native(parsed, SHADER_SIZE, offset=SHADER_TIME, speed=0.0)
        except shaders_mod.ShaderError as e:
            return FAILED, 0, "the node cannot read it (%s)" % e
        program = os.path.join(work, "shader.prog")
        out = os.path.join(work, "shader.jpg")
        with open(program, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(program, 0o640)
        ran = self._render_fn(program, out, JOB_SECONDS)
        words = ""
        if isinstance(ran, tuple):
            ran, words = ran[0], str(ran[1] if len(ran) > 1 else "")
        ran = {True: "ok", False: "failed"}.get(ran, ran)
        if ran == "stopped":
            return DROPPED, 0, ""
        if ran == "again":
            return AGAIN, 0, ""
        if ran == "failed" and "GPU refused" in words:     # the program itself: this file, for good
            return FAILED, 0, "the GPU refused it: " + " ".join(words.replace("the GPU refused the shader:", "").split())[:200]
        if ran == "failed":                         # a build out of time, memory, a file it could not open: later
            self._say_once("render-load", "thumbnails: mctl-render did not take %s: %s" % (os.path.basename(path), words))
            return PASSING, 0, ""
        if ran == "error":                          # mctl-render could not start, or could not draw here at all
            return self._render_fault(key)
        if ran == "ok":
            self._faulted.clear()
        if ran != "ok":                             # out of time
            return PASSING, 0, ""
        got = self._result(work)
        return got if got is not None else (FAILED, 0, "mctl-render wrote no small JPEG")

    def _render_fault(self, key):
        """A job whose mctl-render could not start or draw. The one shader gets no picture for good after TRIES such
        jobs; after RENDER_FAULTS different shaders in a row so, no more are made until the panel starts again (the
        pictures made already are still served)."""
        n = self._faults.get(key, 0) + 1
        self._faults[key] = n
        while len(self._faults) > MAX_RETRY:
            del self._faults[next(iter(self._faults))]
        self._faulted.add(key)
        if len(self._faulted) >= RENDER_FAULTS and self._making_shaders:
            self._making_shaders = False
            self.log("thumbnails: mctl-render could not draw the pictures of %d shaders in a row; no more are made until "
                     "the panel starts again" % len(self._faulted))
        if n >= TRIES:
            return FAILED, 0, "mctl-render could not draw it (%d tries)" % n
        return PASSING, 0, ""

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
        """Run mpv with a deadline; stopped at once when the panel stops or a transition begins. (Starting it has no
        deadline of its own: a fork and exec that hangs would hold this worker, not the panel.)"""
        # HOME is the job's own folder, so nothing mpv might keep lands in the service's home
        outdir = [a for a in args if a.startswith("--vo-image-outdir=")][0].split("=", 1)[1]
        env = {"PATH": "/usr/bin:/bin", "MALLOC_ARENA_MAX": "2", "HOME": outdir}
        try:
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     preexec_fn=_child_setup, env=env, close_fds=True)
        except OSError as e:
            self._say_once("start", "thumbnails: mpv could not start: %s" % e)
            return "error"
        with self._lock:
            self._child = child
        end = time.monotonic() + timeout
        try:
            while True:
                try:
                    child.wait(POLL_SECONDS)
                    break
                except subprocess.TimeoutExpired:
                    pass
                why = None
                try:
                    if self._stop:
                        why = "stopped"
                    elif self.busy():
                        why = "again"
                    elif time.monotonic() > end:
                        why = "timeout"
                except Exception:               # busy() failed: stopped as for a transition; the worker says why
                    why = "again"
                if why:
                    if why == "again":
                        self._busy_at = time.monotonic()
                    return why
        finally:
            if child.poll() is None:            # every way out leaves no mpv behind
                try:
                    child.kill()
                except OSError:
                    pass
                child.wait()
            with self._lock:
                self._child = None
        if self._stop:
            return "stopped"
        if child.returncode < 0:                    # killed by a signal it did not send itself (the kernel's OOM killer)
            return "timeout"
        return "ok" if child.returncode == 0 else "failed"

    # --- a shader's picture: a headless mctl-render of its own -----------------------------------------------------
    def _halted(self, child, end):
        """Raise _Halt when the job must end now: the panel stops, a transition begins, the screen starts showing
        something (unless `always`, or the job is an upload's beside playback), time is up, or the program ended by
        itself."""
        try:
            if self._stop:
                raise _Halt("stopped")
            if self.busy():
                self._busy_at = time.monotonic()
                raise _Halt("again")
            now = time.monotonic()
            if not self.always and not self._job_beside and now - self._showing_asked >= SHOWING_EVERY:
                self._showing_asked = now
                if self._screen_showing():
                    raise _Halt("again")
        except _Halt:
            raise
        except Exception:                           # busy() failed: as for a transition; the worker says why
            self._busy_at = time.monotonic()
            raise _Halt("again")
        if time.monotonic() > end:
            raise _Halt("timeout")
        if child.poll() is not None:
            raise _Halt("error")

    def _ask(self, sock_path, child, end, *command):
        """One command to the job's mctl-render and its answer: (True, data) or (False, its words). Looks for a
        stop, a transition and the deadline every POLL_SECONDS while it waits."""
        while True:                                 # the socket is there once the program has started
            self._halted(child, end)
            s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                s.settimeout(POLL_SECONDS)
                s.connect(sock_path)
                break
            except OSError:
                s.close()
                time.sleep(0.05)
        try:
            s.sendall(json.dumps({"command": list(command), "request_id": 1}).encode() + b"\n")
            buf = b""
            while True:
                self._halted(child, end)
                try:
                    got = s.recv(65536)
                except socket.timeout:
                    continue
                if not got:
                    raise _Halt("error")
                buf += got
                if len(buf) > 1024 * 1024:
                    raise _Halt("error")
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line.decode("utf-8", "replace"))
                    except ValueError:
                        continue
                    if isinstance(msg, dict) and msg.get("request_id") == 1:
                        if msg.get("error") == "success":
                            return True, msg.get("data")
                        return False, str(msg.get("error") or "")
        finally:
            s.close()

    def _until(self, sock_path, child, end, test, *command):
        """Ask again every 50 ms until test(answer) is true."""
        while True:
            ok, data = self._ask(sock_path, child, end, *command)
            if ok and test(data):
                return data
            time.sleep(0.05)

    def _run_render(self, program, out, timeout):
        """Draw a program file into the JPEG `out` with a headless mctl-render of its own, then end it. Answers
        "ok", ("failed", the GPU's words) when the program is refused, "timeout", "stopped", "again" (a transition
        began) or "error" (it could not start, or ended, or answered what it should not)."""
        from . import shaders as shaders_mod
        work = os.path.dirname(program)
        sock_path = os.path.join(work, "s")
        args = [self.render_bin, "--socket=" + sock_path, "--headless=%dx%d" % SHADER_SIZE, "--sources=1"]
        try:
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     preexec_fn=_render_child_setup, env=dict(RENDER_ENV, HOME=work), close_fds=True)
        except OSError as e:
            self._say_once("render-start", "thumbnails: mctl-render could not start: %s" % e)
            return "error"
        with self._lock:
            self._child = child
        end = time.monotonic() + timeout
        quitting = False
        try:
            self._until(sock_path, child, end, lambda d: True, "get_property", "pid")
            self._ask(sock_path, child, end, "set_property", "fbo-format", "rgba8")
            ok, words = self._ask(sock_path, child, end, "loadfile", shaders_mod.carrier_url(SHADER_SIZE, False), "replace")
            if not ok:
                return "error"
            self._until(sock_path, child, end, lambda d: bool(d), "get_property", "path")
            ok, words = self._ask(sock_path, child, end, "mctl-shader", "load", 1, 0, program)
            if not ok:
                return "failed", words
            self._until(sock_path, child, end, lambda d: isinstance(d, list) and d and isinstance(d[0], dict)
                        and (d[0].get("runs") or 0) >= 1, "get_property", "mctl-shaders")
            with open(out, "wb"):                   # the renderer writes only into a file that is there
                pass
            ok, words = self._ask(sock_path, child, end, "screenshot-to-file", out, "window")
            if not ok:
                return "error"
            quitting = True
            try:
                self._ask(sock_path, child, min(end, time.monotonic() + 1.0), "quit")
            except _Halt:
                pass
            return "ok"
        except _Halt as h:
            return h.why
        finally:
            if quitting and child.poll() is None:   # a picture made: it may end by itself a moment later
                try:
                    child.wait(1.0)
                except subprocess.TimeoutExpired:
                    pass
            if child.poll() is None:                # every other way out kills it at once; none leaves one behind
                _kill(child)
                child.wait()
            with self._lock:
                self._child = None

    # --- the sweep -------------------------------------------------------------------------------------------------
    def sweep_now(self):
        """Retries of files that changed or went are forgotten (looked at outside the lock), and the cache looks for
        room again at the next job. No picture is removed here."""
        self._swept = self.clock()
        with self._lock:
            retries = [(k, r[2]) for k, r in self._retry.items()]
            self._roomless_until = None
        stale = [k for k, p in retries if not _there(p, k, self._key_now)]
        with self._lock:
            for k in stale:
                self._retry.pop(k, None)
        self._save_maybe()
