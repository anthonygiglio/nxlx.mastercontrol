# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Start the real panel with a headless mpv behind it, for browser tests.

Prints one JSON line {"port": ..., "pin": ..., "projector_ports": [...]} once it is listening. The projector ports
are two fake PJLink projectors on loopback (the one from tests/test_projector.py, written from the standard):
the first is switched on, has the password "secret1" and a filter warning; the second is in standby; a third (on)
and a fourth (in standby) stay in cooling down and warming up once switched. Loopback is
allowed as a projector address in this harness only, so the browser test never contacts a device on the network.
"""
import json
import os
import signal
import sys
import tempfile
import threading

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
from http.server import ThreadingHTTPServer  # noqa: E402

from mctl import server  # noqa: E402
from mctl.player import Player  # noqa: E402
from tests.test_server import make_test_video  # noqa: E402

tmp = tempfile.mkdtemp()
media = os.path.join(tmp, "video")
os.makedirs(media)
clip = make_test_video(media)
for name in ("intro.mkv", "tunnel.mkv"):
    if clip:
        os.link(clip, os.path.join(media, name))
rundir = os.path.join(tmp, "run")
os.makedirs(rundir, mode=0o700)
os.environ.update(NXLX_STATE_DIR=tmp, NXLX_MEDIA_DIR=media, NXLX_DEV_SPAWN="1")
# The picture helper (D129): a stand-in that answers with plain blocks of the right shape, so the browser test judges the
# panel and does not need a compiler. NXLX_HARNESS_REAL_RASTER=1 uses the real program (make -C render nxlx-raster).
if os.environ.get("NXLX_HARNESS_REAL_RASTER"):
    os.environ.setdefault("NXLX_RASTER_EXEC", os.path.join(os.path.dirname(__file__), "..", "..", "render", "nxlx-raster"))
else:
    os.environ["NXLX_RASTER_EXEC"] = os.path.join(os.path.dirname(os.path.abspath(__file__)), "raster-stand-in.py")
# NXLX_HARNESS_NO_PLAYER=1: a box whose player is not there (the panel says "Player not running"). The control
# inventory (tests/ui/inventory.js) is taken that way, as its fixture was made on a machine without mpv.
_mpv = os.path.join(tmp, "no-such-mpv") if os.environ.get("NXLX_HARNESS_NO_PLAYER") else "mpv"
# NXLX_HARNESS_BOARD=pi3: a node that says it is a Raspberry Pi 3 (the lean tier): its modules, its renderer (classic
# only), its thumbnails (none) and its status are the node's own answers for that board, so the browser test sees the
# panel as a Pi 3 serves it (tests/ui/next-lean.js). Nothing else about the machine changes.
if os.environ.get("NXLX_HARNESS_BOARD"):
    from mctl import hardware as _hardware  # noqa: E402
    _board = {"kind": os.environ["NXLX_HARNESS_BOARD"], "model": "Raspberry Pi 3 Model B Plus Rev 1.3" if os.environ["NXLX_HARNESS_BOARD"] == "pi3" else "harness", "arch": "aarch64"}
    _hardware.detect_board = lambda root="/": dict(_board)
player = Player(mpv_bin=_mpv, extra_args=["--vo=null", "--ao=null"], rundir=rundir)
api, auth, _ = server.build(os.environ, player=player)
# Ask to join (D176): every browser of the test comes from 127.0.0.1, so the limits per address and for all (and the
# wait after a refusal) would stop the browser test after its first few requests. They are raised here, in the harness
# only; tests/test_ask_to_join.py holds the node to the real ones. The one waiting request per address is kept.
from mctl import asktojoin as _asktojoin  # noqa: E402
_asktojoin.ASK_PER_CLIENT = _asktojoin.ASK_GLOBAL = 1000
_asktojoin.REFUSED_COOL = 0.0
_asktojoin.STREAK = 1000
api.asks.set_enabled(True)        # (off by default on a node: the browser test switches it on, and next-ask.js switches it off and on again)


# Text and logos (D129): the player here draws to no screen (--vo=null), so it has no screen size to give and its overlay
# commands judge nothing. The graphics engine is given a screen of 1920 x 1080 and a player that takes what it is told to
# draw, so the panel's Graphics screen shows what a node with a screen would; tests/test_graphics.py holds the engine
# against a fake player and a real mpv.
class _GfxPlayer:
    rundir = rundir

    def osd_size(self):
        return (1920, 1080)

    def graphics_stage(self, ask=True):
        """The renderer's graphics stage (slice 3): a node with it while the file <state dir>/gpu-stage exists, so the browser
        test can see the panel on both kinds of node. Without the file this is classic mpv (stepped fade and typewriter)."""
        return {"slots": 8, "side": 4096} if os.path.exists(os.path.join(tmp, "gpu-stage")) else None

    def graphic(self, *args):
        pass

    def overlay_part(self, *args):
        pass

    def overlay_remove(self, *args):
        pass


api.gfx._player = lambda: _GfxPlayer()
# D90: the report a player on the owner's 1440p monitor writes (the list of tests/test_screenmode.py), so Setup >
# Screen output has a screen's modes to show; the real player here draws to no screen (--vo=null). No pid: the panel
# never takes this for the player it talks to, so nothing is restarted for it.
from mctl import screenmode  # noqa: E402
from tests.test_screenmode import MONITOR, connected  # noqa: E402
_rep = screenmode.decide({"mode": "auto"}, screenmode.parse_help(MONITOR), "", connected(), "harness")
screenmode.write_json(os.path.join(rundir, screenmode.REPORT), dict(_rep, pid=None, boot="harness", at=0))
from tests.test_netd import FakeNm, make_sysfs  # noqa: E402
from mctl.netd import NetService  # noqa: E402

_fake_nm = FakeNm()
_fake_nm.scan_text = ("Leyline Staff:72:WPA2:36\nVenue Guest:40::1\nCorp:60:WPA2 802.1X:6\n"
                      "<img src=x onerror=pwned=1>:30:WPA2:11\n")   # names come from strangers
_keyfiles = os.path.join(tmp, "nm-connections")
os.makedirs(_keyfiles, mode=0o700)
_net_service = NetService(runner=_fake_nm, sysfs=make_sysfs(), keyfile_dir=_keyfiles)


class _DirectNet:
    def request(self, message):
        return _net_service.handle(message)


api.net = _DirectNet()
api._sysfs = _net_service.sysfs
api._ip_json = lambda: [{"ifname": "eth0", "addr_info": [{"family": "inet", "local": "192.168.1.9", "prefixlen": 24}]}]
import ipaddress  # noqa: E402
from mctl import projector  # noqa: E402
from tests.test_projector import FakeProjector  # noqa: E402

projector.PRIVATE = projector.PRIVATE + [ipaddress.ip_network("127.0.0.0/8")]
_fakes = [FakeProjector("secret1"), FakeProjector(slow=True, lamps=(310, 295))]
_fakes[0].power, _fakes[0].errors = "1", "000010"
# Two more, for the pictures and checks of every power state (tests/ui/signal-pages.js): both slow, so the third,
# switched off, stays "cooling down" and the fourth, switched on, stays "warming up". Nothing uses them otherwise.
_fakes += [FakeProjector(slow=True, lamps=(2210,)), FakeProjector(slow=True, lamps=(48,)), FakeProjector(lamps=(7,))]
_fakes[2].power = "1"      # (the fifth is one nobody switches: in standby, so "off" is on the page whatever earlier steps did)

# Two fake MIDI controllers, pipes in place of device files: a Korg nanoKONTROL2 (a controller with a shipped profile)
# and "keys" (one without). They are "plugged in" while the file <midi_dir>/plug exists, and every line of hex bytes
# appended to <midi_dir>/in ("B0 00 40", or "keys: 90 3C 7F" for the second one) is what the controller sends. The
# harness keeps the writing end of each pipe, so a reader never sees the end of the stream.
import time  # noqa: E402
from mctl import midi as midi_mod  # noqa: E402

_midi_dir = os.path.join(tmp, "midi")
os.makedirs(_midi_dir)
_midi_names = {"/dev/snd/midiC7D0": "nanoKONTROL2", "/dev/snd/midiC8D0": "keys"}
# A third, plugged in only while <midi_dir>/plug-launchpad exists: a Novation Launchpad Mini, whose profile has lights
# with a brightness. For the pictures and checks of a style (tests/ui/signal-pages.js); the steps of the browser test
# that count controllers never make that file.
_midi_pad = "/dev/snd/midiC9D0"
_midi_names[_midi_pad] = "Mini"
_midi_pipes = {}


def _midi_open(path):
    r, w = os.pipe()
    _midi_pipes[_midi_names[path]] = w
    return r


def _midi_feed():
    done = 0
    while True:
        time.sleep(0.1)
        try:
            with open(os.path.join(_midi_dir, "in")) as f:
                lines = f.read().split("\n")[:-1]
        except OSError:
            continue
        for line in lines[done:]:
            name, _, data = line.rpartition(":")
            w = _midi_pipes.get(name.strip() or "nanoKONTROL2")
            if w is not None:
                os.write(w, bytes.fromhex(data.replace(" ", "")))
        done = len(lines)


def _midi_light_open(path):
    """The lights: what the box writes to a fake controller ends up in <midi_dir>/out, one message a line in hex
    ("b0 20 7f"). Another pipe; no device."""
    r, w = os.pipe()
    os.set_blocking(w, False)

    def drain():
        rest = b""
        while True:
            chunk = os.read(r, 4096)
            if not chunk:
                return
            rest += chunk
            whole = len(rest) - len(rest) % 3
            with open(os.path.join(_midi_dir, "out"), "a") as f:
                for i in range(0, whole, 3):
                    f.write(rest[i:i + 3].hex(" ") + "\n")
            rest = rest[whole:]
    threading.Thread(target=drain, daemon=True).start()
    return w


api.midi.stop()
api.midi = midi_mod.MidiHub(api, api.settings, open_fn=_midi_open, namer=lambda p: _midi_names[p], describer=lambda p: "Launchpad Mini" if p == _midi_pad else _midi_names[p],
                            lister=lambda: [p for p in sorted(_midi_names) if os.path.exists(os.path.join(_midi_dir, "plug-launchpad" if p == _midi_pad else "plug"))],
                            scan_interval=0.3,
                            light_open_fn=_midi_light_open)
api.midi.apply()
threading.Thread(target=_midi_feed, daemon=True).start()

# A file of the page that does not arrive, for the checks of mctl/web/load.js (tests/ui/delivery.js). Each line of the
# file <delivery_file> is "<path> <how>", and the next request for that path uses the line up: "drop" closes the
# connection with no answer (what a full queue or a lost connection is to a browser), "busy" answers 503 as the box
# does at its cap of connections, "broken" delivers a script that cannot run. This is in the harness only: the
# box's own server (mctl/server.py) has no such switch, and nothing on a box runs this file.
from urllib.parse import urlsplit  # noqa: E402

_delivery = os.path.join(tmp, "delivery")
_delivery_lock = threading.Lock()


def _undelivered(path):
    with _delivery_lock:
        try:
            with open(_delivery) as f:
                lines = [line.split() for line in f.read().split("\n") if line.strip()]
        except OSError:
            return None
        for i, line in enumerate(lines):
            if len(line) == 2 and line[0] == path:
                del lines[i]
                with open(_delivery, "w") as f:
                    f.write("".join("%s %s\n" % (a, b) for a, b in lines))
                return line[1]
    return None


class _TestHandler(server.make_handler(api, auth)):
    def do_GET(self):
        how = _undelivered(urlsplit(self.path).path)
        if how == "drop":
            self.close_connection = True
            return None
        if how == "busy":           # the very bytes of MctlServer.process_request at the cap
            self.close_connection = True
            self.wfile.write(b"HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return None
        if how == "broken":
            return self._send(200, b"(", server.TYPES[".js"])
        return super().do_GET()


httpd = server.MctlServer(("127.0.0.1", 0), _TestHandler)
print(json.dumps({"port": httpd.server_address[1], "pin": auth.current_pin, "projector_ports": [f.port for f in _fakes], "midi_dir": _midi_dir,
                  "delivery_file": _delivery}), flush=True)
# The test (or a run that ended badly) stops this process with SIGTERM, which by default ends it at once and leaves
# its mpv running: turn it into an exit, so the finally below runs and the player is stopped.
def _end(*_):
    # a second SIGTERM (the test's exit handler after its wait) must not cut Player.stop() short before its SIGKILL
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    sys.exit(0)


signal.signal(signal.SIGTERM, _end)
try:
    httpd.serve_forever()
finally:
    api.thumbs.stop()           # the thumbnails' worker and the mpv it may be running (D166)
    api.clipcheck.stop()        # the look at an uploaded clip, and its mpv (D180)
    player.stop()
