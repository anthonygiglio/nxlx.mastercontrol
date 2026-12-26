#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""What a shader's picture (D181) costs beside what the node is playing: seconds each, the peak memory of the job,
and the frames the output dropped while they were made, against the same time with nothing being made.

  sudo -u nxlx-web python3 tools/shader-thumb-cost.py --yes [--pictures 10] [--quiet 20] [--socket PATH]

Not during a show: it makes pictures beside what is playing, which the node itself never does (D181), and that may
cost the output frames. Run it on a test node from the release folder (the one with mctl/ and render/), with a clip
playing on the screen (a 1080p clip for the open measurement of D181). While the screen shows something it refuses
to run without --yes. It never starts under the memory floor of the node's own pictures (SHADER_MEMORY_FLOOR). It asks the player only for its counters: mpv's frame-drop-count
and mistimed-frame-count, and on the New renderer its own flips and drops (mctl-render). The pictures are made with
the node's own code and settings (mctl/thumbs.py, the playback gate left open as NXLX_SHADER_THUMBS=always would),
in a folder of their own under /tmp that is removed at the end; the node's thumbnail cache is not touched.
"""
import argparse
import glob
import json
import os
import resource
import shutil
import socket
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

from mctl import paths, renderer, thumbs  # noqa: E402


def ask(path, *command):
    """One command to the player's socket; its data or None."""
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(2.0)
    try:
        s.connect(path)
        s.sendall(json.dumps({"command": list(command), "request_id": 7}).encode() + b"\n")
        buf = b""
        while True:
            got = s.recv(65536)
            if not got:
                return None
            buf += got
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                try:
                    msg = json.loads(line.decode("utf-8", "replace"))
                except ValueError:
                    continue
                if isinstance(msg, dict) and msg.get("request_id") == 7:
                    return msg.get("data") if msg.get("error") == "success" else None
    except OSError:
        return None
    finally:
        s.close()


def counters(path):
    """(time, {counter: value}) of the player now."""
    out = {}
    for name in ("frame-drop-count", "mistimed-frame-count", "vo-delayed-frame-count"):
        v = ask(path, "get_property", name)
        if isinstance(v, (int, float)):
            out[name] = v
    r = ask(path, "get_property", "mctl-render")
    if isinstance(r, dict):
        for k in ("flips", "drops", "late"):
            if isinstance(r.get(k), (int, float)):
                out["mctl-render " + k] = r[k]
    return time.monotonic(), out


def change(a, b):
    secs = b[0] - a[0]
    return secs, {k: b[1][k] - a[1][k] for k in b[1] if k in a[1]}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pictures", type=int, default=10, help="bundled shaders to draw (default 10)")
    ap.add_argument("--quiet", type=float, default=20.0, help="seconds counted with nothing being made first (default 20)")
    ap.add_argument("--socket", default=paths.player_socket(), help="the player's socket")
    ap.add_argument("--yes", action="store_true", help="run while the screen shows something (a test node, never a show)")
    a = ap.parse_args()
    print("Not during a show: this makes shader pictures beside what plays, and may cost the output frames.", flush=True)
    if not renderer.available():
        sys.exit("no mctl-render at %s: this release draws no shader pictures" % renderer.binary())
    if not counters(a.socket)[1]:
        sys.exit("the player at %s gives no counters (is it running, and may this user open its socket?)" % a.socket)
    from mctl.player import Ipc
    if thumbs.screen_quiet(Ipc(a.socket).batch):
        print("note: nothing is playing; start a clip on the screen to measure it beside playback")
    elif not a.yes:
        sys.exit("the screen shows something: run again with --yes on a test node, never during a show")
    free = thumbs.memory_available()
    if free is not None and free < thumbs.SHADER_MEMORY_FLOOR:
        sys.exit("%d MB free, under the %d MB floor of the node's own pictures: not run"
                 % (free // (1024 * 1024), thumbs.SHADER_MEMORY_FLOOR // (1024 * 1024)))
    files = sorted(glob.glob(os.path.join(HERE, "mctl", "shaders.d", "*.fs")))[:max(1, a.pictures)]
    work = tempfile.mkdtemp(prefix="shader-thumb-cost-")
    try:
        first = counters(a.socket)
        time.sleep(a.quiet)
        quiet = change(first, counters(a.socket))
        t = thumbs.Thumbs(os.path.join(work, "thumbs"), rest=0, quiet=0.0, render_bin=renderer.binary(), always=True,
                          log=print)
        jobs = {}                               # shader file -> [(what its job came to, seconds)]
        draw = t._render_fn

        def timed(program, out, timeout):
            path, began = t._working_path, time.monotonic()
            ran = draw(program, out, timeout)
            jobs.setdefault(path, []).append((ran if not isinstance(ran, tuple) else " ".join(map(str, ran)),
                                              time.monotonic() - began))
            return ran
        t._render_fn = timed
        start = counters(a.socket)
        for f in files:
            t.token(os.path.realpath(f))
        while not t.idle():
            time.sleep(0.05)
        during = change(start, counters(a.socket))
        made = sum(1 for f in files if t.token(os.path.realpath(f)))
        t.stop()
        for f in files:                         # each job, so a missing picture says why ("timeout": over 15 s)
            p = os.path.realpath(f)
            print("  %s: %s" % (os.path.basename(f), ", ".join("%s %.1f s" % j for j in jobs.get(p, [])) or "no job ran")
                  + ("" if p in t._ready.values() else "  (no picture)"))
        peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss // 1024
        print("board: %s" % (open("/proc/device-tree/model").read().strip("\0\n") if os.path.exists("/proc/device-tree/model") else "not known"))
        print("quiet %.1f s: %s" % (quiet[0], ", ".join("%s +%g" % kv for kv in sorted(quiet[1].items()))))
        print("%d pictures (%d made) in %.1f s, %.2f s each: %s" % (len(files), made, during[0], during[0] / len(files),
              ", ".join("%s +%g" % kv for kv in sorted(during[1].items()))))
        for name in ("flips", "drops"):
            k = "mctl-render " + name
            if k in quiet[1] and k in during[1]:
                print("  %s a second: %.1f quiet, %.1f while made" % (name, quiet[1][k] / quiet[0], during[1][k] / during[0]))
        print("peak memory of one job (the largest child): %d MB" % peak)
        print("memory free now: %s MB" % ((thumbs.memory_available() or 0) // (1024 * 1024)))
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
