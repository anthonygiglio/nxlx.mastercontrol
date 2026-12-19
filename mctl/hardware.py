# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Hardware and OS detection, read from /proc and /sys only (and amixer, for which HDMI sound PCMs have a screen).

Every function takes an optional `root` so tests can point it at a fake tree.
Nothing here calls vcgencmd, tvservice or other Raspberry Pi specific tools.
"""

import glob
import os
import platform
import re
import shutil
import subprocess


def _read(root, path):
    try:
        with open(os.path.join(root, path.lstrip("/")), "rb") as f:
            return f.read().replace(b"\0", b"").decode("utf-8", "replace").strip()
    except OSError:
        return None


# Raspberry Pi device-tree model names by the silicon under them. The exact model stays in detect_board()["model"].
_PI_NUMBERED = {"2": "pi3", "3": "pi3", "4": "pi4", "400": "pi4", "5": "pi5", "500": "pi5"}   # Pi 2 is Pi 3 class
_PI_COMPUTE = {"3": "pi3", "4": "pi4", "5": "pi5"}       # Compute Module 3, 4 (and 4S), 5


def pi_kind(model):
    """The kind for a Raspberry Pi device-tree model string, by its silicon: Pi 400 and Compute Module 4 are Pi 4,
    Pi 500 and Compute Module 5 are Pi 5, Pi 2, Pi 3 (A+, B+) and Zero 2 W are Pi 3 class. A Pi 1, a Zero (not 2), a
    Compute Module 1 and anything unnamed are below the supported floor: pi-other."""
    if "Raspberry Pi" not in model:
        return None
    if re.search(r"Raspberry Pi Zero 2\b", model):
        return "pi3"
    m = re.search(r"Raspberry Pi Compute Module (\d+)", model)
    if m:
        return _PI_COMPUTE.get(m.group(1), "pi-other")
    m = re.search(r"Raspberry Pi (\d+)", model)
    if m:
        return _PI_NUMBERED.get(m.group(1), "pi-other")
    return "pi-other"


def tier(kind):
    """How much a board is asked to do: "lean" (Pi 3 class), "standard" (Pi 4 class), "full" (Pi 5, x86) or "unknown"
    (a Pi below the floor, an ARM board the node cannot name). mctl/profile.py reads it for every value; renderer.gles2_only
    also treats the Pi 1 class (pi-other) as lean for one purpose: the same OpenGL ES 2 chip."""
    return {"pi3": "lean", "pi4": "standard", "pi5": "full", "x86": "full"}.get(kind, "unknown")


def detect_board(root="/"):
    """Return {'kind', 'model', 'arch'}.

    kind is one of pi3, pi4, pi5, pi-other, x86, arm-other (pi_kind says which Pi model is which).
    """
    arch = platform.machine() if root == "/" else "unknown"
    model = _read(root, "/proc/device-tree/model") or _read(root, "/sys/firmware/devicetree/base/model")
    kind = pi_kind(model) if model else None
    if kind is None:
        if arch in ("x86_64", "i386", "i686", "AMD64"):
            kind = "x86"
        elif any(v in (_read(root, "/proc/cpuinfo") or "") for v in ("GenuineIntel", "AuthenticAMD")):
            kind = "x86"
        else:
            kind = "arm-other"
    if model is None:
        cpu = _read(root, "/proc/cpuinfo") or ""
        m = re.search(r"model name\s*:\s*(.+)", cpu)
        model = m.group(1).strip() if m else "unknown"
    return {"kind": kind, "model": model, "arch": arch}


def os_release(root="/"):
    text = _read(root, "/etc/os-release") or ""
    out = {}
    for line in text.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k] = v.strip().strip('"')
    return {"name": out.get("PRETTY_NAME", "unknown"), "id": out.get("ID", ""),
            "version_codename": out.get("VERSION_CODENAME", "")}


def temperatures(root="/"):
    """Thermal zones in degrees C, from /sys/class/thermal (works on Pi and x86)."""
    result = []
    pattern = os.path.join(root, "sys/class/thermal/thermal_zone*")
    for zone in sorted(glob.glob(pattern)):
        raw = _read("/", os.path.join(zone, "temp"))
        if raw is None:
            continue
        try:
            celsius = int(raw) / 1000.0
        except ValueError:
            continue
        result.append({"zone": os.path.basename(zone),
                       "type": _read("/", os.path.join(zone, "type")) or "",
                       "celsius": round(celsius, 1)})
    return result


def drm_connectors(root="/"):
    """Display connectors from /sys/class/drm with connection state, modes and card: `cardN-NAME` is the output NAME
    of /dev/dri/cardN, so `card` is N (on a Pi 4 the outputs are card1's; card0 is v3d, which has none)."""
    result = []
    pattern = os.path.join(root, "sys/class/drm/card*-*")
    for path in sorted(glob.glob(pattern)):
        head, name = os.path.basename(path).split("-", 1)
        status = _read("/", os.path.join(path, "status")) or "unknown"
        modes = (_read("/", os.path.join(path, "modes")) or "").split()
        m = re.fullmatch(r"card([0-9]{1,3})", head)
        result.append({"connector": name, "status": status, "modes": modes, "card": int(m.group(1)) if m else None})
    return result


def connector_kind(name):
    """"hdmi", "composite", "dsi", "dp", "vga", "dvi", "lvds" or "other" for a connector's kernel name (HDMI-A-1, Composite-1, DSI-1,
    DP-2, eDP-1 ...)."""
    n = str(name).lower()
    for prefix, kind in (("hdmi", "hdmi"), ("composite", "composite"), ("dsi", "dsi"), ("dp", "dp"), ("edp", "dp"), ("vga", "vga"),
                         ("dvi", "dvi"), ("lvds", "lvds")):
        if n.startswith(prefix):
            return kind
    return "other"


def output_label(name):
    """The name a person reads for a connector: "HDMI 1", "AV (composite)", "DSI 1", "DisplayPort 2"."""
    kind = connector_kind(name)
    num = re.search(r"-([0-9]+)$", str(name))
    n = num.group(1) if num else ""
    return {"hdmi": "HDMI " + n, "composite": "AV (composite)" + (" " + n if n not in ("", "1") else ""), "dsi": "DSI " + n,
            "dp": ("eDP " if str(name).lower().startswith("edp") else "DisplayPort ") + n}.get(kind, str(name)).strip()


def outputs(root="/"):
    """Every display connector the kernel lists for this board, a writeback connector left out (it is not a screen)."""
    return [c for c in drm_connectors(root) if not c["connector"].lower().startswith("writeback")]


def av_capable(kind):
    """True for a Raspberry Pi: the AV (composite) output exists on the board (a Pi 5's is a pad to solder to; a Pi Zero's, a header)."""
    return kind in ("pi3", "pi4", "pi5", "pi-other")


def playback_profile(board, has_desktop):
    """Suggested mpv settings for this board. Values are starting points that
    nxlx-selftest verifies on the real device."""
    kind = board["kind"]
    args = ["--hwdec=auto-safe"]
    notes = []
    if not has_desktop:
        args += ["--vo=gpu", "--gpu-context=drm"]
    if kind in ("pi3", "pi4"):
        # mpv's own cheap-rendering profile (bilinear scaling, no dither, no peak detection). Measured on a Pi 4 at
        # 2560x1440: playing 1080p H.264 dropped 15 frames a second with the default scalers and none with these.
        args.append("--profile=fast")
        notes.append("Cheap scaling is on (--profile=fast); the default scalers drop frames on a Pi at 1440p.")
    if kind == "pi5":
        notes.append("Pi 5 has no hardware H.264 decode; use HEVC files or expect software decode.")
    if kind == "pi3":
        notes.append("Pi 3 class is the weakest supported board; check heavy files with nxlx-selftest first.")
    return {"mpv_args": args, "notes": notes}


def has_desktop(env=None):
    env = os.environ if env is None else env
    return bool(env.get("WAYLAND_DISPLAY") or env.get("DISPLAY"))


# --- the sound device of a screen on a PC (J-155, D137) ----------------------------------------------------------------
# On a PC the ALSA default is the analog jack, so mpv's own "auto" never reaches the screen's HDMI sound. What was
# measured on an Intel M710q (Kaby Lake HD 630, three screens on HDMI-A-1, -2, -3, 2026-11-14), each PCM playing a tone
# into capture cards: PCM 3 reached HDMI-A-1 and PCM 8 reached HDMI-A-2 (PCM 7, presumably HDMI-A-3). The HDA driver
# gives PCMs to pins as screens come, so neither pin order nor port order says which PCM is which screen. The ELD of
# each PCM (its maker, product and monitor name, from the screen's EDID) also contradicted the EDIDs: PCM 8's ELD had
# the product of HDMI-A-3's EDID, yet its tone came out on HDMI-A-2. So only these are trusted: which PCMs have a screen
# (ALSA's "HDMI/DP,pcm=N Jack" controls); one PCM with a screen is the screen's; with several, a match only when every
# screen on both sides is told apart by name, maker and product. Read through `amixer -c N contents` (alsa-utils).
_EDID_HEADER = b"\x00\xff\xff\xff\xff\xff\xff\x00"
_HDA_HDMI_DEVICES = (3, 7, 8, 9, 10, 11)       # HDA's HDMI PCM numbers, in hdmi:DEV=k order, when pcmNp/info says nothing
_AMIXER_HEAD = re.compile(r"numid=[0-9]+,iface=([A-Z]+),name='([^']*)'(?:,device=([0-9]{1,3}))?")
_JACK = re.compile(r"HDMI/DP,pcm=([0-9]{1,3}) Jack")


def _edid(connector, root="/"):
    want = re.compile(r"card[0-9]{1,3}-" + re.escape(str(connector)))
    for path in sorted(glob.glob(os.path.join(root, "sys/class/drm/card*-*"))):
        if not want.fullmatch(os.path.basename(path)):
            continue
        try:
            with open(os.path.join(path, "edid"), "rb") as f:
                data = f.read(256)
        except OSError:
            continue
        if len(data) >= 128 and data[:8] == _EDID_HEADER:
            return data
    return None


def edid_monitor_name(connector, root="/"):
    """The monitor name in a DRM connector's EDID (its 0xFC descriptor), or None (no screen, no name, unreadable)."""
    data = _edid(connector, root)
    for off in (54, 72, 90, 108):
        d = (data or b"")[off:off + 18]
        if len(d) == 18 and d[:3] == b"\0\0\0" and d[3] == 0xFC:
            return d[5:18].split(b"\n")[0].decode("ascii", "replace").strip() or None
    return None


def edid_identity(connector, root="/"):
    """(monitor name, maker, product) of a DRM connector's screen, maker and product as the ELD carries them
    (little-endian, "0x2157"), or None without an EDID."""
    data = _edid(connector, root)
    if not data:
        return None
    return (edid_monitor_name(connector, root) or "", "0x%04x" % int.from_bytes(data[8:10], "little"),
            "0x%04x" % int.from_bytes(data[10:12], "little"))


def eld_identity(eld):
    """(monitor name, maker, product) from ELD bytes (CEA-861 ELD: name length in byte 4, maker at 16, product at 18,
    the name from 20), or None for an empty ELD (no screen)."""
    if len(eld) < 20 or not any(eld):
        return None
    mnl = eld[4] & 0x1F
    name = eld[20:20 + mnl].split(b"\0")[0].decode("ascii", "replace").strip()
    return (name, "0x%04x" % int.from_bytes(eld[16:18], "little"), "0x%04x" % int.from_bytes(eld[18:20], "little"))


def parse_amixer(text):
    """{pcm device: {"jack": True | False | None, "eld": bytes | None}} from `amixer -c N contents`."""
    out = {}
    current = None
    for line in (text or "").splitlines():
        head = _AMIXER_HEAD.match(line.strip())
        if head:
            iface, name, device = head.groups()
            jack = _JACK.fullmatch(name) if iface == "CARD" else None
            if jack:
                current = (int(jack.group(1)), "jack")
            elif iface == "PCM" and name == "ELD" and device is not None:
                current = (int(device), "eld")
            else:
                current = None
            continue
        value = re.match(r"\s*:\s*values=(.*)$", line)
        if current is None or not value:
            continue
        entry = out.setdefault(current[0], {"jack": None, "eld": None})
        if current[1] == "jack":
            entry["jack"] = value.group(1).strip() == "on"
        else:
            try:
                entry["eld"] = bytes(int(v, 16) for v in value.group(1).split(",") if v.strip())
            except ValueError:
                entry["eld"] = None
        current = None
    return out


def _amixer(card, run=None):
    exe = shutil.which("amixer") if run is None else "amixer"
    if not exe:
        return None
    try:
        r = (run or subprocess.run)([exe, "-c", str(card), "contents"], capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout if r.returncode == 0 else None


def hdmi_sound_screens(root="/", run=None):
    """The HDMI and DisplayPort sound PCMs that have a screen, by ALSA's jack controls: [{"card", "card_id", "device",
    "hdmi_index", "identity"}], `identity` being the ELD's (name, maker, product) or None. None when the read failed
    (amixer missing, failing or timing out on a card), so a caller can tell a failed read from no screens.
    `run` stands in for subprocess.run (tests)."""
    found = []
    failed = False
    for card_dir in sorted(glob.glob(os.path.join(root, "proc/asound/card[0-9]*"))):
        m = re.fullmatch(r"card([0-9]{1,3})", os.path.basename(card_dir))
        card_id = _read("/", os.path.join(card_dir, "id"))
        if not m or not card_id or not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", card_id):
            continue
        text = _amixer(int(m.group(1)), run)
        if text is None:
            failed = True
            continue
        controls = parse_amixer(text)
        named = {}
        for info in glob.glob(os.path.join(card_dir, "pcm*p", "info")):
            dm = re.fullmatch(r"pcm([0-9]{1,3})p", os.path.basename(os.path.dirname(info)))
            nm = re.search(r"(?m)^name: HDMI ([0-9]{1,2})\s*$", _read("/", info) or "")
            if dm and nm:
                named[int(dm.group(1))] = int(nm.group(1))
        for device in sorted(controls):
            if controls[device]["jack"] is not True:
                continue
            k = named.get(device, _HDA_HDMI_DEVICES.index(device) if device in _HDA_HDMI_DEVICES else None)
            eld = controls[device]["eld"]
            found.append({"card": int(m.group(1)), "card_id": card_id, "device": device, "hdmi_index": k,
                          "identity": eld_identity(eld) if eld else None})
    return None if failed else found


def hdmi_sound_for(connector, connectors, root="/", run=None, screens=None):
    """The sound PCM (an item of hdmi_sound_screens, with "how") of the screen on DRM connector `connector`, or None
    when it cannot be told safely. `connectors` is drm_connectors() (each with "status": "connected" or not).

    1. One PCM with a screen: it is this screen's ("the only screen"), the common case of one projector on a PC.
    2. Several: only when every PCM's ELD and every connected HDMI or DisplayPort screen's EDID has a (name, maker,
       product) that no other on its side has, and the connector's is one PCM's ("monitor name and model"). Two
       screens that look alike on either side give None: on the M710q the ELDs and EDIDs did not agree (D137).
    `screens` is hdmi_sound_screens() when the caller has read it already."""
    if connector_kind(connector) not in ("hdmi", "dp"):
        return None
    if screens is None:
        screens = hdmi_sound_screens(root, run)
    if not screens:
        return None
    if len(screens) == 1:
        return dict(screens[0], how="the only screen")
    if len(screens) < 2:
        return None
    elds = [s["identity"] for s in screens]
    connected = [c["connector"] for c in connectors if c.get("status") == "connected"
                 and connector_kind(c.get("connector")) in ("hdmi", "dp")]
    edids = [edid_identity(c, root) for c in connected]
    if connector not in connected or None in elds or None in edids:
        return None
    if len(set(elds)) != len(elds) or len(set(edids)) != len(edids):
        return None
    mine = edid_identity(connector, root)
    same = [s for s in screens if s["identity"] == mine]
    return dict(same[0], how="monitor name and model") if len(same) == 1 else None


# The sound outputs the panel offers (D154). mpv's audio-device-list names every way into every card: on a Pi 4 that is
# 19 entries for 3 outputs (the bare backends, then plughw, default, sysdefault, hdmi and dmix of each card). The panel
# gets one entry per output, with a plain name; any name mpv lists is still accepted when it is chosen.
_ALSA_CARD = re.compile(r"alsa/([a-z0-9_]{1,24}):CARD=([A-Za-z0-9_-]{1,32})(?:,DEV=([0-9]{1,3}))?")
# Which of a card's forms stands for it, best first: sysdefault is what Automatic picks on a Pi, plughw on a PC (D137).
_SOUND_FORMS = ("sysdefault", "plughw", "hdmi", "default", "front", "iec958", "dmix", "hw")
_SOUND_NOT_OUTPUTS = ("usbstream",)
# ALSA's own plugins, listed without a card: not an output of this node. Any other cardless ALSA name with a
# description (alsa/bluealsa, a PCM someone defined in an asoundrc) is one, named by its description.
_ALSA_PLUGINS = frozenset("""null default sysdefault dmix dsnoop hw plughw front rear center_lfe side surround21
    surround40 surround41 surround50 surround51 surround71 iec958 spdif hdmi modem phoneline a52 dca lavrate lavcrate
    lavcrate_fast lavcrate_faster lavcrate_high lavcrate_higher samplerate samplerate_best samplerate_linear
    samplerate_medium samplerate_order speexrate speexrate_best speexrate_medium speex upmix vdownmix jack oss pulse
    pipewire usbstream""".split())
_SOUND_SERVERS = {"pulse": "PulseAudio", "pipewire": "PipeWire"}
_SOUND_BACKENDS = {"auto": "Automatic", "alsa": "ALSA's default", "pulse": "PulseAudio's default",
                   "pipewire": "PipeWire's default", "jack": "JACK", "sdl": "SDL", "sndio": "sndio", "oss": "OSS",
                   "openal": "OpenAL", "null": "No sound"}


def _sound_card_label(card, form, dev, head):
    """(label, card name, Pi connector or None, HDMI index or None) for one form of an ALSA card. `head` is the first
    part of mpv's description ("vc4-hdmi-0, MAI PCM i2s-hifi-0"), or "" when only the name is known."""
    card_name, _, pcm = head.partition(", ") if ", " in head else ("", "", "")
    card_name, pcm = card_name.strip() or card, pcm.strip()
    if card == "Headphones":
        return "Headphone jack", card_name, None, None
    m = re.fullmatch(r"vc4hdmi([0-9]?)", card)
    if m:
        n = int(m.group(1) or 0) + 1
        return ("HDMI %d" % n if m.group(1) else "HDMI"), card_name, "HDMI-A-%d" % n, None
    k = re.fullmatch(r"HDMI ([0-9]{1,2})", pcm)
    if k or (form == "hdmi" and dev is not None):
        index = int(k.group(1)) if k else dev
        return "HDMI or DisplayPort %d" % (index + 1), card_name, None, index
    if "analog" in pcm.lower():
        return "Analog jack", card_name, None, None
    if "digital" in pcm.lower() or form == "iec958":
        return "Digital out (S/PDIF)", card_name, None, None
    if pcm and pcm not in ("USB Audio", card_name):
        return "%s, %s" % (card_name, pcm), card_name, None, None
    return card_name, card_name, None, None


def sound_name_label(name):
    """A plain name for an mpv sound output known only by its name (one saved before, or one no longer listed)."""
    if name in _SOUND_BACKENDS:
        return _SOUND_BACKENDS[name]
    m = _ALSA_CARD.fullmatch(name)
    if m:
        return _sound_card_label(m.group(2), m.group(1), int(m.group(3)) if m.group(3) else None, "")[0]
    server, _, rest = name.partition("/")
    if server in _SOUND_SERVERS and rest:
        return "%s, through %s" % (rest, _SOUND_SERVERS[server])
    return name


def sound_outputs(devices, connected=(), screens=None, chosen="auto", automatic="auto"):
    """The panel's list of sound outputs from mpv's `devices` ([{"name", "description"}]): one per real output, with a
    plain label. Pure: everything it needs is passed in.

    - An ALSA card device (`alsa/FORM:CARD=X[,DEV=N]`) is grouped with the other forms of the same output: the same
      card and the same first part of mpv's description (the PCM's name, which mpv puts before the first "/"). The
      group is offered once, by `chosen` if that is one of its names, else by `automatic`, else by its best form in
      _SOUND_FORMS order (sysdefault on a Pi, as Automatic picks; plughw on a PC). usbstream is not an output.
    - Names on a Pi: "Headphone jack", "HDMI 1" and "HDMI 2" (vc4hdmi0 and vc4hdmi1), with ", screen connected" when
      that HDMI connector is in `connected` (DRM connector names). On a PC: "HDMI or DisplayPort K" (ALSA's HDMI K-1),
      with ", NAME connected" or ", screen connected" when `screens` (hardware.hdmi_sound_screens()) has a screen on
      it; "Analog jack"; "Digital out (S/PDIF)"; any other card by its name. Two outputs with one label get the card's
      name, or the PCM's name, after it; every label in the list is different (a number when nothing else differs).
    - PulseAudio and PipeWire outputs (`pulse/X`, `pipewire/X`) are kept, by mpv's description, and so is an ALSA
      name without a card that has a description and is not one of ALSA's own plugins (alsa/bluealsa, a PCM of an
      asoundrc), by its description. The bare backends (auto, alsa, jack, sdl, sndio, pulse, pipewire, oss, openal...)
      and ALSA's plugins (alsa/null, alsa/default, alsa/dmix, the rate converters...) are left out.
    - `chosen` (the saved output) is always in the list, so the page shows what is in use: when it was left out above
      it is added at the end, with ", not found now" when mpv does not list it at all.

    Returns {"outputs": [{"name", "label"}], "device_label", "automatic_label"}."""
    connected = set(connected or ())
    groups, order = {}, []
    listed = set()
    servers, others = [], []
    for d in devices or []:
        name, desc = d.get("name"), str(d.get("description") or "")
        if not isinstance(name, str):
            continue
        listed.add(name)
        m = _ALSA_CARD.fullmatch(name)
        if m and m.group(1) not in _SOUND_NOT_OUTPUTS:
            form, card, dev = m.group(1), m.group(2), int(m.group(3)) if m.group(3) else None
            head = desc.split("/")[0].strip()
            # mpv gives ALSA's "CARD NAME, PCM NAME/what this form is"; without a PCM name, the device number
            key = (card, head) if ", " in head else (card, form == "hdmi", dev or 0)
            if key not in groups:
                label, card_name, conn, index = _sound_card_label(card, form, dev, head)
                groups[key] = {"names": [], "label": label, "card": card, "card_name": card_name, "conn": conn,
                               "index": index, "pcms": set(), "pcm": head.partition(", ")[2].strip() if ", " in head else ""}
                order.append(key)
            g = groups[key]
            g["names"].append((form, name))
            if dev is not None and form != "hdmi":
                g["pcms"].add(dev)
            continue
        server, _, rest = name.partition("/")
        if server in _SOUND_SERVERS and rest:
            servers.append({"name": name, "label": "%s, through %s" % (desc.strip()[:80] or rest, _SOUND_SERVERS[server])})
        elif server == "alsa" and rest and rest.split(":")[0] not in _ALSA_PLUGINS and ":CARD=" not in rest:
            words = desc.split("/")[0].strip()[:80]
            if words and not words.startswith("Default ("):
                others.append({"name": name, "label": words})
    out, labels = [], {}
    for key in order:
        g = groups[key]
        names = [n for _, n in g["names"]]
        pick = chosen if chosen in names else automatic if automatic in names else \
            sorted(g["names"], key=lambda fn: _SOUND_FORMS.index(fn[0]) if fn[0] in _SOUND_FORMS else len(_SOUND_FORMS))[0][1]
        out.append({"name": pick, "group": g})
    # Two outputs of one name get what tells them apart: the card's name, else the PCM's name (ALC892 "Analog" and
    # "Alt Analog" on one card), else the card's id; a number when none does (the last pass makes every label unique).
    alike = {}
    for o in out:
        alike.setdefault(o["group"]["label"], []).append(o["group"])
    suffix = {}
    for label, gs in alike.items():
        if len(gs) < 2:
            continue
        for part in ("card_name", "pcm", "card"):
            values = [g[part] for g in gs]
            if all(values) and len(set(values)) == len(values):
                for g in gs:
                    suffix[id(g)] = g[part]
                break
    result = []
    for o in out:
        g = o["group"]
        label = g["label"]
        if id(g) in suffix:
            label = "%s (%s)" % (label, suffix[id(g)])
        if g["conn"] and g["conn"] in connected:
            label += ", screen connected"
        elif g["index"] is not None or g["pcms"]:
            on = [s for s in (screens or []) if s.get("card_id") == g["card"]
                  and ((g["index"] is not None and s.get("hdmi_index") == g["index"]) or s.get("device") in g["pcms"])]
            if on:
                who = (on[0].get("identity") or ("",))[0]
                label += ", %s connected" % who if who else ", screen connected"
        result.append({"name": o["name"], "label": label, "names": [n for _, n in g["names"]]})
    result += [dict(s, names=[s["name"]]) for s in others + servers]
    used = set()
    for r in result:                    # every label in the list is different from every other
        label, n = r["label"], 2
        while label in used:
            label = "%s %d" % (r["label"], n)
            n += 1
        used.add(label)
        r["label"] = label
        for name in r.pop("names"):
            labels[name] = r["label"]
    device_label = "Automatic"
    if chosen != "auto":
        device_label = labels.get(chosen) or sound_name_label(chosen) + ("" if chosen in listed else ", not found now")
        if chosen not in [r["name"] for r in result]:
            result.append({"name": chosen, "label": device_label})
    automatic_label = "the player's own choice" if automatic == "auto" else labels.get(automatic) or sound_name_label(automatic)
    return {"outputs": result, "device_label": device_label, "automatic_label": automatic_label}


# PC graphics by PCI vendor: the Debian package with its VA-API driver (install/install.sh installs it on x86_64) and the
# driver files it brings. An Intel PC node played 4K60 HEVC with nothing dropped only once intel-media-va-driver was in
# (J-152); without it mpv's --hwdec=auto-safe falls back to software decoding without a word.
VA_VENDORS = {
    "0x8086": ("Intel", "intel-media-va-driver", ("iHD", "i965")),
    "0x1002": ("AMD", "mesa-va-drivers", ("radeonsi",)),
}


def gpu_vendors(root="/"):
    """The PCI vendor ids ("0x8086") of the display controllers (PCI class 0x03xxxx), sorted, each once."""
    found = set()
    for dev in glob.glob(os.path.join(root, "sys/bus/pci/devices/*")):
        cls = _read("/", os.path.join(dev, "class")) or ""
        vendor = (_read("/", os.path.join(dev, "vendor")) or "").lower()
        if cls.lower().startswith("0x03") and re.fullmatch(r"0x[0-9a-f]{4}", vendor):
            found.add(vendor)
    return sorted(found)


def va_drivers(root="/"):
    """The VA-API driver names installed ("iHD" for iHD_drv_video.so), sorted, each once."""
    names = set()
    for d in ("usr/lib/*/dri", "usr/lib/dri", "usr/lib64/dri"):
        for f in glob.glob(os.path.join(root, d, "*_drv_video.so")):
            names.add(os.path.basename(f)[:-len("_drv_video.so")])
    return sorted(names)


def va_decoding(root="/", machine=None):
    """Whether a PC node can decode video in hardware through VA-API, as information (nxlx-selftest reports it and never
    fails on it). `available` is True, False, or None where VA-API is not how this board decodes (a Pi, not x86_64)."""
    machine = machine or platform.machine()
    render = sorted(os.path.basename(p) for p in glob.glob(os.path.join(root, "dev/dri/renderD*")))
    vendors = gpu_vendors(root)
    drivers = va_drivers(root)
    out = {"machine": machine, "render_nodes": render, "gpu_vendors": vendors, "va_drivers": drivers, "available": None,
           "missing_package": None}
    if machine not in ("x86_64", "amd64"):
        out["text"] = "Not checked: VA-API is how PC nodes decode in hardware; this board has its own way."
        return out
    known = [VA_VENDORS[v] for v in vendors if v in VA_VENDORS]
    if not render:
        out["available"] = False
        out["text"] = "No hardware decoding: there is no /dev/dri/renderD node (no graphics driver is loaded)."
        return out
    if not known:
        out["available"] = bool(drivers)
        out["text"] = ("A VA-API driver is installed (%s), for graphics this check does not know." % ", ".join(drivers)) if drivers else \
            "No hardware decoding through VA-API: no Intel or AMD graphics was found, and no VA-API driver is installed."
        return out
    for name, package, files in known:
        have = [d for d in files if d in drivers]
        if have:
            out["available"] = True
            out["text"] = "Hardware decoding is available: the VA-API driver %s for the %s graphics." % (have[0], name)
            return out
    name, package, _ = known[0]
    out["available"] = False
    out["missing_package"] = package
    out["text"] = "No hardware decoding: the %s graphics has no VA-API driver. Install %s (the installer does, when it can reach the network)." % (name, package)
    return out


def report(root="/"):
    board = detect_board(root)
    return {
        "board": board,
        "os": os_release(root),
        "temperatures": temperatures(root),
        "displays": drm_connectors(root),
        "profile": playback_profile(board, has_desktop()),
    }
