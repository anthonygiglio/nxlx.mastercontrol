# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""nxlx-rootfs: protect the system disk from power loss with a read-only root.

With an overlay root, everything written since boot lives in RAM and vanishes
at reboot, so a pulled plug cannot corrupt the SD card or SSD. This module does
not invent that mechanism; it drives the tools distributions already ship:

* Raspberry Pi OS: `raspi-config nonint enable_overlayfs|disable_overlayfs`
* Debian, Ubuntu and other x86: the `overlayroot` package

Changes take effect after a reboot, which this tool never triggers itself.

With the read-only disk on, nothing written after boot would survive a restart: not the PIN, the scenes, the devices,
the uploaded graphics, the settings or the Wi-Fi. So `enable` also needs the kept settings disk (mctl/kept.py, D148),
which holds those few folders outside the read-only root; `enable --without-kept` turns it on without, as before.
"""

import os
import shlex
import shutil
import subprocess
import sys


class RootfsError(Exception):
    pass


# What the updater and the panel say while the read-only root is on (an update or a rollback would be lost at the next restart).
UPDATE_REFUSAL = ("The system disk is read-only (power-loss protection is on), so an update would be lost at the next restart. "
                  "Turn it off with: sudo nxlx-rootfs disable, restart, update, then sudo nxlx-rootfs enable and restart.")


def current_state(proc_mounts="/proc/mounts"):
    """'overlay' if / is an overlay filesystem right now, else 'normal'."""
    try:
        with open(proc_mounts) as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 3 and parts[1] == "/":
                    return "overlay" if parts[2] == "overlay" or parts[0] == "overlayroot" else "normal"
    except OSError:
        pass
    return "normal"


OVERLAYROOT_CONFS = ("/etc/overlayroot.conf", "/etc/overlayroot.local.conf")     # the second overrides the first
PI_CMDLINES = ("/boot/firmware/cmdline.txt", "/boot/cmdline.txt")
GRUB_FILES = ("/etc/default/grub",)
GRUB_DIR = "/etc/default/grub.d"
GRUB_KEYS = ("GRUB_CMDLINE_LINUX", "GRUB_CMDLINE_LINUX_DEFAULT")
OFF_VALUES = ("", "disabled")


class _Unknown(Exception):
    pass


def _read(root, path):
    """The text of a small file under `root`, None if it is not there; _Unknown if it is there and cannot be read."""
    full = os.path.join(root, path.lstrip("/")) if root else path
    try:
        with open(full, "rb") as f:
            return f.read(65536).decode("utf-8", "replace")
    except FileNotFoundError:
        return None
    except OSError as e:
        raise _Unknown("%s could not be read (%s)" % (path, e))


def _assignments(text, path, keys):
    """[(key, value, append)] of the shell assignments of `keys` in a sourced config file, in order, quotes taken off.
    `append` is True for KEY+=value. Lines joined by a trailing backslash are one line; only lines that assign one of
    `keys` (also after "export") are read, so other shell code in the file cannot make it unreadable. A trailing ";" is
    not part of the value."""
    out = []
    for line in text.replace("\\\n", "").splitlines():
        s = line.strip()
        if s.startswith("export "):
            s = s[len("export "):].lstrip()
        if not any(s.startswith(k + "=") or s.startswith(k + "+=") for k in keys):
            continue
        try:
            words = shlex.split(s, comments=True)
        except ValueError:
            raise _Unknown("%s has a line that cannot be read: %r" % (path, line[:80]))
        if not words:
            continue
        key, _eq, value = words[0].rstrip(";").partition("=")
        out.append((key.rstrip("+"), value, key.endswith("+")))
    return out


def _cmdline_on(words):
    """True if the kernel command line turns a read-only root on: overlayroot= with a value that is not off (the
    overlayroot package; newer raspi-config), or boot=overlay (older raspi-config)."""
    for word in words:
        key, eq, value = word.partition("=")
        if eq and key == "overlayroot" and value.strip("'\"") not in OFF_VALUES:
            return True
        if word == "boot=overlay":
            return True
    return False


def looks_like_pi(root=""):
    """True on a Raspberry Pi, from the device tree's model (also under a test root)."""
    for path in ("/proc/device-tree/model", "/sys/firmware/devicetree/base/model"):
        try:
            text = _read(root, path)
        except _Unknown:
            continue
        if text and "Raspberry Pi" in text:
            return True
    return False


def next_boot(root="", pi=False):
    """(state, why) of the next boot: 'overlay' if anything is set to turn the read-only root on, 'normal' if nothing is,
    'unknown' if that cannot be told. Read: /etc/overlayroot.conf and .local.conf (overlayroot="..." in either quoting;
    the local one wins), the Pi's cmdline.txt (overlayroot= or boot=overlay; on a Pi, a cmdline.txt that is not found is
    'unknown'), and a PC's kernel command line in /etc/default/grub and grub.d (GRUB_CMDLINE_LINUX and _DEFAULT). Any
    one source that turns it on is enough: a refusal is the safe side. Looks only; reads at most 64 KB of each file."""
    try:
        value = None
        for path in OVERLAYROOT_CONFS:
            text = _read(root, path)
            for _key, v, append in _assignments(text or "", path, ("overlayroot",)):
                value = (value or "") + v if append else v
        if value is not None and value not in OFF_VALUES:
            return "overlay", "overlayroot is set to %r" % value
        found = False
        for path in PI_CMDLINES:
            text = _read(root, path)
            if text is None:
                continue
            found = True
            if _cmdline_on(text.split()):
                return "overlay", "%s turns it on" % path
        if pi and not found:
            return "unknown", "the Pi's cmdline.txt was not found in /boot/firmware or /boot (is the boot partition mounted?)"
        grubs = list(GRUB_FILES)
        try:
            grubs += sorted(os.path.join(GRUB_DIR, n) for n in os.listdir(os.path.join(root, GRUB_DIR.lstrip("/")) if root else GRUB_DIR)
                            if n.endswith(".cfg"))
        except FileNotFoundError:
            pass
        except OSError as e:
            raise _Unknown("%s could not be read (%s)" % (GRUB_DIR, e))
        for path in grubs:
            text = _read(root, path)
            for key, v, _append in _assignments(text or "", path, GRUB_KEYS):      # += only adds words: either way, read them
                if _cmdline_on(v.split()):
                    return "overlay", "%s turns it on in %s" % (path, key)
    except _Unknown as e:
        return "unknown", str(e)
    return "normal", ""


def requested_state(root="", pi=False):
    """The state alone of next_boot()."""
    return next_boot(root, pi)[0]


def detect_backend(board_kind, which=shutil.which):
    if board_kind.startswith("pi") and which("raspi-config"):
        return "raspi-config"
    if which("overlayroot-chroot") or which("overlayroot"):
        return "overlayroot"
    return None


def commands(backend, action, state):
    """Command lists to run for enable/disable. Raises if the request makes no sense."""
    if backend == "raspi-config":
        return [["raspi-config", "nonint", "enable_overlayfs" if action == "enable" else "disable_overlayfs"]]
    if backend == "overlayroot":
        if action == "enable":
            return [["sh", "-c", "printf 'overlayroot=\"tmpfs:recurse=0\"\\n' > /etc/overlayroot.local.conf"]]
        inner = "printf 'overlayroot=\"\"\\n' > /etc/overlayroot.local.conf"
        if state == "overlay":
            # Editing the config while the overlay is active would only change RAM.
            return [["overlayroot-chroot", "sh", "-c", inner]]
        return [["sh", "-c", inner]]
    raise RootfsError("no supported tool found: on Raspberry Pi OS use raspi-config; "
                      "elsewhere install overlayroot (sudo apt install overlayroot)")


def media_on_root(media_dir):
    """True if the media folder lives on the same filesystem as / (it would be lost at reboot)."""
    try:
        return os.stat(media_dir).st_dev == os.stat("/").st_dev
    except OSError:
        return True


def status(board_kind, media_dir, proc_mounts="/proc/mounts", which=shutil.which, kept=None):
    out = {"root": current_state(proc_mounts), "backend": detect_backend(board_kind, which),
           "media_dir": media_dir, "media_on_root": media_on_root(media_dir)}
    if kept is not None:
        out["kept"] = kept.status()
    return out


def change(action, board_kind, media_dir, force=False, runner=subprocess.run,
           proc_mounts="/proc/mounts", which=shutil.which, log=print, kept=None):
    """`kept` is a mctl.kept.Kept: with it, `enable` is refused unless the kept settings disk is ready (and a media
    folder inside the kept folders is not counted as on the system disk). Without it (None) nothing is checked."""
    state = current_state(proc_mounts)
    backend = detect_backend(board_kind, which)
    media_kept = False
    if action == "enable":
        if state == "overlay":
            log("read-only root is already active")
            return
        if kept is not None:
            from . import kept as keptmod
            try:
                media_kept = kept.check_for_enable(media_dir)
            except keptmod.KeptError as e:
                raise RootfsError(str(e))
        if media_on_root(media_dir) and not force and not media_kept:
            raise RootfsError("%s is on the system disk; files added while the overlay is active would be lost at "
                              "reboot. Put media on a separate disk or USB drive, or use --force." % media_dir)
    cmds = commands(backend, action, state)
    for cmd in cmds:
        r = runner(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise RootfsError("%s failed: %s" % (" ".join(cmd[:3]), (r.stderr or r.stdout).strip()))
    log("%s requested. Reboot to apply. Settings in /etc/nxlx can only be changed with the root writable." % action)
    if kept is not None and action == "enable":
        log("The settings already live on the kept settings disk (nxlx-kept prepare copied them); they survive every restart.")
    if kept is not None and action == "disable" and kept.configured():
        log("The kept settings disk stays in use: the settings keep living on it, so nothing is lost or copied back.")


def main(argv=None):
    import argparse
    import json

    from . import hardware
    ap = argparse.ArgumentParser(prog="nxlx-rootfs", description=__doc__.split("\n")[0])
    ap.add_argument("action", choices=["status", "enable", "disable"])
    ap.add_argument("--force", action="store_true", help="enable even if media is on the system disk")
    ap.add_argument("--without-kept", action="store_true",
                    help="enable without the kept settings disk: every setting is lost at each restart")
    args = ap.parse_args(argv)
    media = os.environ.get("NXLX_MEDIA_DIR", "/var/lib/nxlx/video")
    kind = hardware.detect_board()["kind"]
    from . import kept as keptmod
    keep = None if (args.without_kept and args.action == "enable") else keptmod.Kept()
    try:
        if args.action == "status":
            print(json.dumps(status(kind, media, kept=keep), indent=2))
        else:
            if os.geteuid() != 0:
                raise RootfsError("run as root (sudo)")
            if keep is None:
                print("nxlx-rootfs: WARNING: no kept settings disk: the PIN, scenes, devices, graphics, settings and Wi-Fi "
                      "will be lost at every restart.", file=sys.stderr)
            change(args.action, kind, media, force=args.force, kept=keep)
    except RootfsError as e:
        print("nxlx-rootfs: %s" % e, file=sys.stderr)
        return 1
    return 0
