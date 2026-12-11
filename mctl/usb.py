# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""USB drive automount by label, called from a udev-triggered systemd unit.

Replaces mountusb.sh (which mounted sda1 and sda2 on the same folder) and the
hardcoded /dev/sda mount in the old backend, which on an x86 box is the system
disk. Rules of this module:

* every USB partition gets its own folder under /media/nxlx/<label>
* /media/usb points at the most recently mounted one (what old presets expect)
* mounted read-only unless NXLX_USB_RW=1, with nosuid,nodev,noexec, because a
  drive yanked mid-write at a gig is the usual way to corrupt it
* the one exception is the node's own media drive (mctl/mediadrive.py, D143, D152): an
  exFAT partition labelled Nxx-MEDIA (or the older Nxx-CLIPS) that root claimed on this node (the marker on
  the drive carries the secret of the node's root-only claim record). It is checked
  with fsck.exfat -p, mounted in a folder only root can reach, and only its media
  folder is bound at /media/nxlx-media for the panel; if the check fails, that
  binding is read-only too
* never touch a disk that also holds the running system
"""

import fcntl
import grp
import os
import re
import subprocess
import sys
import tempfile
import time

from . import mediadrive, paths

DEVNODE = re.compile(r"^/dev/sd[a-z]{1,2}[0-9]{0,2}$")
ALLOWED_FS = {"vfat", "exfat", "ext2", "ext3", "ext4", "ntfs"}
SYSTEM_MOUNTS = ("/", "/boot", "/boot/firmware", "/home", "/var", "/usr", "/etc")
DEFAULT_BASE = "/media/nxlx"
DEFAULT_LINK = "/media/usb"
DEFAULT_STATE = "/var/lib/nxlx"
DEFAULT_ROOT_STATE = paths.ROOT_STATE_DIR       # root's own folder: the claim record (J-178)
LOCK_SECONDS = 900          # a claim from a terminal waits this long for the lock (another stick's check is at most 600 s)
# A media drive being mounted by its unit waits at most this long, so that this wait, the check (mediadrive.FSCK_SECONDS)
# and the mounts stay well inside the unit's TimeoutStartSec (20 min); a test holds that sum.
MOUNT_LOCK_SECONDS = 60
_ismount = os.path.ismount
_exists = os.path.exists


class UsbError(Exception):
    pass


def sanitize_label(label, fallback):
    """Safe folder name: a-z 0-9 . _ - only, no leading dot, at most 32 chars."""
    clean = re.sub(r"[^A-Za-z0-9._-]", "_", label or "")[:32].lstrip(".")
    return clean or fallback


def parent_disk(devnode):
    return re.sub(r"[0-9]+$", "", devnode)


def backing_disks(paths=SYSTEM_MOUNTS, sysfs="/sys/dev/block", stat=os.stat):
    """Disks that hold the running system, found from device numbers, so a root shown as
    /dev/root (or an overlay) in /proc/mounts cannot hide the system disk."""
    disks = set()
    for path in paths:
        try:
            dev = stat(path).st_dev
        except OSError:
            continue
        name = os.path.basename(os.path.realpath("%s/%d:%d" % (sysfs, os.major(dev), os.minor(dev))))
        if re.match(r"^sd[a-z]+[0-9]*$", name):
            disks.add(parent_disk("/dev/" + name))
    return disks


def read_mounts(path="/proc/mounts"):
    mounts = []
    with open(path) as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 2:
                # /proc/mounts escapes spaces as \040
                mounts.append((parts[0], parts[1].replace("\\040", " ")))
    return mounts


def mount_options(fstype, rw, gid, errors_ro=False):
    opts = ["rw" if rw else "ro", "nosuid", "nodev", "noexec", "noatime"]
    if fstype in ("vfat", "exfat", "ntfs"):
        opts += ["uid=0", "umask=0002" if gid is not None else "umask=0022"]
        if gid is not None:
            opts.append("gid=%d" % gid)
    if fstype == "vfat":
        opts.append("utf8")
    if errors_ro:
        # The kernel's exfat driver takes errors=continue|panic|remount-ro (fs/exfat/super.c). A driver that does not
        # is caught by the mount failing, and the mount is tried once more without it (see _mount_media_drive).
        opts.append("errors=remount-ro")
    return ",".join(opts)


def probe(devnode, runner=subprocess.run):
    """Filesystem type, label and uuid from blkid."""
    try:
        r = runner(["blkid", "-o", "export", devnode], capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        raise UsbError("blkid did not answer for %s within 15 s" % devnode)
    if r.returncode != 0:
        raise UsbError("no filesystem found on %s" % devnode)
    info = {}
    for line in r.stdout.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            info[k] = v
    return info


def _gid():
    try:
        return grp.getgrnam("nxlx-svc").gr_gid
    except KeyError:
        return None


def _free_mountpoint(base, name, mounted_points):
    candidate, n = os.path.join(base, name), 2
    while candidate in mounted_points or (os.path.isdir(candidate) and os.listdir(candidate)):
        candidate = os.path.join(base, "%s-%d" % (name, n))
        n += 1
    return candidate


def _check_device(devnode, mounts, system_disks):
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r (not a USB disk device node)" % devnode)
    disk = parent_disk(devnode)
    if disk in (backing_disks() if system_disks is None else system_disks):
        raise UsbError("refusing %s: %s holds the running system" % (devnode, disk))
    for dev, point in mounts:
        if parent_disk(dev) == disk and point in SYSTEM_MOUNTS:
            raise UsbError("refusing %s: %s holds the running system (%s)" % (devnode, disk, point))


# --- where the media drive's private things live -------------------------------------------------------------------------
LEGACY_BIND = "/media/nxlx-clips"            # where the media folder was bound before D152


def _legacy_bind(env):
    return env.get("NXLX_DRIVE_LEGACY_BIND", LEGACY_BIND)


def _legacy_status(env):
    return os.path.join(_run_dir(env), "clip-stick.json")


def _run_dir(env):
    return env.get("NXLX_USB_RUN", paths.USB_DIR)


def _status_path(env):
    return env.get("NXLX_DRIVE_STATUS", os.path.join(_run_dir(env), "media-drive.json"))


def _bind_dir(env):
    return env.get("NXLX_DRIVE_MEDIA", mediadrive.DEFAULT_MEDIA_BIND)


def _private(env, name):
    """A folder under the run folder that only root can enter (peek/, mnt/)."""
    path = os.path.join(_run_dir(env), name)
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    return path


class _Lock:
    """flock on <run>/media.lock: one claim or media drive mount at a time, with a deadline."""

    def __init__(self, env, seconds=None):
        self.path = os.path.join(_run_dir(env), "media.lock")
        self.seconds = float(env.get("NXLX_DRIVE_LOCK_SECONDS", LOCK_SECONDS)) if seconds is None else seconds
        self.fd = None

    def __enter__(self):
        os.makedirs(os.path.dirname(self.path), mode=0o755, exist_ok=True)
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
        end = time.monotonic() + self.seconds
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except BlockingIOError:
                if time.monotonic() >= end:
                    os.close(self.fd)
                    self.fd = None
                    raise UsbError("another media drive mount or claim is still running")
                time.sleep(0.2)

    def __exit__(self, *exc):
        if self.fd is not None:
            os.close(self.fd)          # closing releases the lock
            self.fd = None


def _run(runner, cmd, timeout, log):
    """A mount or umount; a time-out is a failure (returncode None), never an exception."""
    try:
        return runner(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        log("%s did not finish in %d s" % (" ".join(cmd[:1] + cmd[-1:]), timeout))
        return subprocess.CompletedProcess(cmd, None, "", "timed out")


def _ok(r):
    return r.returncode == 0


def _umount(runner, point, log, lazy=False):
    """Unmount; True only for a clean unmount. A plain unmount that fails is detached lazily (so the folder can go),
    and still counts as a failure: something held the stick."""
    r = _run(runner, ["umount"] + (["-l"] if lazy else []) + [point], 60, log)
    if not _ok(r) and not lazy:
        log("could not unmount %s (%s); detaching it" % (point, (r.stderr or r.stdout).strip()))
        _run(runner, ["umount", "-l", point], 30, log)
    return _ok(r)


def _peek_marker(devnode, env, runner, log):
    """Mount the partition read-only at a folder of this call's own, read its marker, unmount. Returns (marker, ok):
    ok is False when the look could not be finished cleanly, and then the stick is mounted as any other stick."""
    try:
        peek = tempfile.mkdtemp(prefix=os.path.basename(devnode) + ".", dir=_private(env, "peek"))
    except OSError as e:
        log("could not make a folder to look at %s: %s" % (devnode, e))
        return None, False
    r = _run(runner, ["mount", "-t", "exfat", "-o", mount_options("exfat", False, None), devnode, peek], 60, log)
    if not _ok(r):
        log("could not look for a media drive marker on %s: %s" % (devnode, (r.stderr or r.stdout).strip()))
        _umount(runner, peek, log, lazy=True)            # a mount that timed out may still have happened
        _rmdir(peek)
        return None, False
    try:
        marker = mediadrive.read_marker(peek)
    finally:
        done = _umount(runner, peek, log)
        _rmdir(peek)
    if not done:
        log("the look at %s could not be unmounted cleanly; treating it as any other stick" % devnode)
        return None, False
    return marker, True


def _rmdir(path):
    try:
        os.rmdir(path)
    except OSError:
        pass


def _mount(runner, driver, opts, devnode, point, log=print):
    return _run(runner, ["mount", "-t", driver, "-o", opts, devnode, point], 60, log)


def _bind(runner, src, dst, writable, log):
    """Bind `src` at `dst` with its own nosuid,nodev,noexec (and ro unless `writable`)."""
    r = _run(runner, ["mount", "--bind", src, dst], 60, log)
    if not _ok(r):
        return r
    flags = "remount,bind,%s,nosuid,nodev,noexec" % ("rw" if writable else "ro")
    r2 = _run(runner, ["mount", "-o", flags, dst], 60, log)
    if not _ok(r2):
        _umount(runner, dst, log, lazy=True)
    return r2


def mount(devnode, env=None, runner=subprocess.run, proc_mounts="/proc/mounts", log=print, system_disks=None):
    env = os.environ if env is None else env
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r (not a USB disk device node)" % devnode)
    mounts = read_mounts(proc_mounts)
    if any(dev == devnode for dev, p in mounts if p.rstrip("/") == _legacy_bind(env).rstrip("/")):
        # The drive is up the way a release before D152 mounted it (its clips folder bound at the old place), for example
        # after an update with the drive plugged in: take that down and mount it the new way, with no reboot.
        log("%s is mounted the older way (at %s); mounting it again as a media drive" % (devnode, _legacy_bind(env)))
        try:
            unmount(devnode, env=env, runner=runner, proc_mounts=proc_mounts, log=log, strict=True)
        except UsbError as e:                  # in use: no lazy unmount and no check on a live mount
            log("%s; %s is left as it was" % (e, devnode))
            return None
        mounts = read_mounts(proc_mounts)
    if any(dev == devnode for dev, _ in mounts):
        log("%s is already mounted" % devnode)
        return None
    _check_device(devnode, mounts, system_disks)
    info = probe(devnode, runner)
    if info.get("TYPE", "") not in ALLOWED_FS:
        raise UsbError("unsupported filesystem %r on %s" % (info.get("TYPE", ""), devnode))
    if _claimed_here(info, env):
        # The label and volume of this node's claim: its marker holds the claim's secret, so this stick is never
        # mounted where others can read it. It is the media drive, or it is not mounted at all.
        outcome = {}
        with _Lock(env, float(env.get("NXLX_DRIVE_LOCK_SECONDS", MOUNT_LOCK_SECONDS))):
            point = _mount_media_drive(devnode, info, env, runner, log, proc_mounts, outcome)
        if point is None and outcome.get("not_accepted"):
            # Plugged in, but its marker is not this node's claim: the panel says so until it is pulled (ExecStop
            # clears it). The start succeeds, so ExecStopPost does not clear it at once.
            mediadrive.write_status(_status_path(env), {"device": devnode, "label": info.get("LABEL"), "state": "not-accepted",
                                                       "why": "its marker does not match this node"})
            log("%s was not accepted as this node's media drive (its marker does not match); it is not mounted" % info.get("LABEL"))
            return None
        if point is None:
            record = mediadrive.read_record(env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE))
            if record is not None and record.get("label") != info.get("LABEL"):
                raise UsbError("%s is this node's media drive but its label and its record do not agree (a relabel that was not "
                               "finished); it is not mounted. Run the relabel again: sudo nxlx-usb relabel %s" % (info.get("LABEL"), devnode))
            raise UsbError("%s has the label and volume of this node's media drive but did not pass as it; it is not "
                           "mounted (look at the lines above; plug it in again, or claim it again)" % info.get("LABEL"))
        return point
    return _mount_plain(devnode, info, env, runner, proc_mounts, log)


def _claimed_here(info, env):
    """True for an exFAT partition that is this node's claimed drive: the claim record's number and volume serial, under
    the label Nxx-MEDIA or the older Nxx-CLIPS (so a drive stays locked while a relabel is half done)."""
    if not mediadrive.candidate(info):
        return False
    return mediadrive.same_drive(mediadrive.read_record(env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE)), info.get("LABEL"), info.get("UUID", ""))


def _mount_plain(devnode, info, env, runner, proc_mounts, log, force_ro=False):
    """Every stick but the node's own media drive, as before: /media/nxlx/<label>, read-only unless NXLX_USB_RW=1."""
    base = env.get("NXLX_USB_BASE", DEFAULT_BASE)
    link = env.get("NXLX_USB_LINK", DEFAULT_LINK)
    rw = env.get("NXLX_USB_RW", "0") == "1" and not force_ro
    fstype = info.get("TYPE", "")
    name = sanitize_label(info.get("LABEL"), os.path.basename(devnode))
    os.makedirs(base, mode=0o755, exist_ok=True)
    point = _free_mountpoint(base, name, {p for _, p in read_mounts(proc_mounts)})
    os.makedirs(point, mode=0o755, exist_ok=True)
    driver = "ntfs3" if fstype == "ntfs" else fstype
    r = _mount(runner, driver, mount_options(fstype, rw, _gid()), devnode, point, log)
    if not _ok(r):
        _rmdir(point)
        raise UsbError("mount failed: %s" % (r.stderr or r.stdout).strip())
    _point_link(link, point, log)
    log("mounted %s (%s, %s) at %s" % (devnode, fstype, "rw" if rw else "ro", point))
    return point


def _is_own(devnode, info, env, runner, log, outcome=None):
    """(record, marker_ok): the node's claim record for this partition and whether the stick's marker carries its
    secret. No record, a record for another label or volume, or a marker without the secret: not the node's. A marker
    that was read and does not match sets outcome["not_accepted"]."""
    outcome = {} if outcome is None else outcome
    state = env.get("NXLX_STATE_DIR", DEFAULT_STATE)
    node_id = mediadrive.own_node_id(state)
    record = mediadrive.read_record(env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE))
    label, uuid = info.get("LABEL"), info.get("UUID", "")
    if node_id is None or not mediadrive.record_matches(record, label, uuid):
        return None, False
    marker, done = _peek_marker(devnode, env, runner, log)
    if not done:
        return None, False
    if not mediadrive.marker_matches(marker, node_id, label, record, uuid):
        log("%s has no marker with this node's claim on it" % label)
        outcome["not_accepted"] = True
        return None, False
    return record, True


def _clear_leftover(bind_dir, env, runner, proc_mounts, log):
    """A binding at bind_dir whose device node is gone (its stick pulled while no unit stopped it, for example after a
    claim): take it and that device's private mount down, and clear its status. True when bind_dir is free now."""
    if not _ismount(bind_dir):
        return True
    mounts = read_mounts(proc_mounts)
    sources = [dev for dev, p in mounts if p.rstrip("/") == bind_dir.rstrip("/")]
    if not sources or not all(DEVNODE.match(dev) and not _exists(dev) for dev in sources):
        return False
    for dev in sources:
        log("taking down the media binding of %s, which is no longer plugged in" % dev)
        unmount(dev, env=env, runner=runner, proc_mounts=proc_mounts, log=log)
    return not _ismount(bind_dir)


def _mount_media_drive(devnode, info, env, runner, log, proc_mounts="/proc/mounts", outcome=None):
    """The node's own media drive, under the lock. Returns the media folder (or the private folder of a stick without
    one), or None when it did not pass as the media drive; then nothing of it is left mounted."""
    outcome = {} if outcome is None else outcome
    bind_dir = _bind_dir(env)
    if not _clear_leftover(bind_dir, env, runner, proc_mounts, log):
        log("another media drive is already at %s; %s is not mounted" % (bind_dir, devnode))
        return None
    record, own = _is_own(devnode, info, env, runner, log, outcome)
    if not own:
        return None
    state = env.get("NXLX_STATE_DIR", DEFAULT_STATE)
    node_id, label, uuid = mediadrive.own_node_id(state), info.get("LABEL"), info.get("UUID", "")
    status_path = _status_path(env)
    status = {"device": devnode, "label": label, "state": "checking", "why": ""}
    priv = os.path.join(_private(env, "mnt"), os.path.basename(devnode))
    mounted = bound = done = False
    try:
        mediadrive.write_status(status_path, status)              # the panel says "checking" while fsck runs
        ok, why = mediadrive.fsck(devnode, runner, log)           # before the writable mount, never after
        if not ok:
            log("media drive %s: %s; mounting it read-only" % (label, why))
        os.makedirs(priv, mode=0o700, exist_ok=True)
        gid = _gid()
        if ok:
            r = _mount(runner, "exfat", mount_options("exfat", True, gid, errors_ro=True), devnode, priv, log)
            if not _ok(r):
                log("the exfat driver refused errors=remount-ro (%s); mounting the media drive without it"
                    % (r.stderr or r.stdout).strip())
                r = _mount(runner, "exfat", mount_options("exfat", True, gid), devnode, priv, log)
        else:
            r = _mount(runner, "exfat", mount_options("exfat", False, gid), devnode, priv, log)
        if not _ok(r):
            _umount(runner, priv, log, lazy=True)
            raise UsbError("mount failed: %s" % (r.stderr or r.stdout).strip())
        mounted = True
        # The stick could have been swapped between the look and this mount: the marker is read again here.
        marker = mediadrive.read_marker(priv)
        if not mediadrive.marker_matches(marker, node_id, label, record, uuid):
            log("%s changed between the check and the mount" % label)
            outcome["not_accepted"] = True
            return None
        writable = ok
        if writable:
            try:
                mediadrive.ensure_media_folder(priv)
                if not mediadrive.has_new_marker(priv):         # a drive made before D152: the new marker replaces the old
                    mediadrive.write_marker(priv, dict(marker, label=label))
                mediadrive.migrate_flat(priv, log=log)      # its flat clips folder moves into the layout, once
            except (OSError, mediadrive.MediaDriveError) as e:
                log("media drive %s: could not make the media folder (%s)" % (label, e))
                writable, why = False, "no media folder"
        if not mediadrive.has_media_folder(priv):
            status.update(state="no-media", why=why or "no media folder")
            mediadrive.write_status(status_path, status)
            log("mounted %s (%s) without a media folder; the library stays on the SD card" % (devnode, label))
            done = True
            return priv
        os.makedirs(bind_dir, mode=0o755, exist_ok=True)
        r = _bind(runner, os.path.join(priv, mediadrive.MEDIA_FOLDER), bind_dir, writable, log)
        if not _ok(r):
            raise UsbError("could not bind the media folder: %s" % (r.stderr or r.stdout).strip())
        bound = True
        _carry_over(record, state, label, uuid, env, log)
        status.update(state="in" if writable else "read-only", why=why)
        mediadrive.write_status(status_path, status)
        log("mounted %s (%s, the node's media drive, %s) with its media folder at %s"
            % (devnode, label, "rw" if writable else "ro", bind_dir))
        done = True
        return bind_dir
    finally:
        if not done:                                             # whatever stopped it, nothing of it stays up
            if bound:
                _run(runner, ["umount", "-l", bind_dir], 30, log)
            if mounted:
                _umount(runner, priv, log)
            _rmdir(priv)
            mediadrive.clear_status(status_path, devnode)


def _carry_over(record, state, label, uuid, env, log):
    """A claim kept under the older file name (D143) is written again under the new one, with the same secret."""
    root_dir = env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE)
    try:
        if mediadrive.record_is_old(root_dir):
            mediadrive.write_claim(state, label, uuid, record["token"], root_dir=root_dir, claimed=record.get("claimed"))
            log("the claim of %s was carried over to the media drive's own record" % label)
    except (OSError, mediadrive.MediaDriveError) as e:
        log("the claim of %s could not be carried over (%s); it still works under its old name" % (label, e))


def _point_link(link, point, log):
    if os.path.lexists(link) and not os.path.islink(link):
        log("%s is a real folder; not replacing it with a link" % link)
        return
    tmp = link + ".tmp"
    try:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        os.makedirs(os.path.dirname(link), exist_ok=True)
        os.symlink(point, tmp)
        os.replace(tmp, link)
    except OSError as e:
        log("could not update %s: %s" % (link, e))


def unmount(devnode, env=None, runner=subprocess.run, proc_mounts="/proc/mounts", log=print, strict=False):
    """Take everything of `devnode` down. Lazily by default (the device may be gone). With `strict` (a claim or a relabel,
    which are about to write to the drive) each unmount is a plain one, and a drive that is in use stops it with an
    UsbError before anything is written."""
    env = os.environ if env is None else env
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r" % devnode)
    link = env.get("NXLX_USB_LINK", DEFAULT_LINK)
    base = env.get("NXLX_USB_BASE", DEFAULT_BASE)
    bind_dirs = {_bind_dir(env).rstrip("/"), _legacy_bind(env).rstrip("/")}      # the legacy place is known too (D152)
    mnt = os.path.join(_run_dir(env), "mnt")
    peek = os.path.join(_run_dir(env), "peek")
    if not strict:
        mediadrive.clear_status(_status_path(env), devnode)          # the library goes back to the SD first
        mediadrive.clear_status(_legacy_status(env), devnode)
    points = [p for dev, p in read_mounts(proc_mounts) if dev == devnode]
    # The media binding first (it sits on the private mount), then the private mount, then a look left over, then the
    # ordinary folders.
    order = sorted(points, key=lambda p: 0 if p.rstrip("/") in bind_dirs else 1 if os.path.dirname(p.rstrip("/")) == mnt else 2)
    for point in order:
        parent = os.path.dirname(point.rstrip("/"))
        if point.rstrip("/") not in bind_dirs and parent not in (base.rstrip("/"), mnt, peek):
            log("not unmounting %s: outside %s" % (point, base))
            continue
        if strict:
            r = _run(runner, ["umount", point], 60, log)
            if not _ok(r):
                raise UsbError("the drive is in use; stop playback and try again (%s: %s)" % (point, (r.stderr or r.stdout).strip() or "busy"))
        else:
            _run(runner, ["umount", "-l", point], 30, log)            # lazy: the device may be gone
        if point.rstrip("/") not in bind_dirs:
            _rmdir(point)
        if os.path.islink(link) and os.readlink(link) == point:
            os.unlink(link)
        log("unmounted %s from %s" % (devnode, point))
    if strict:
        mediadrive.clear_status(_status_path(env), devnode)
        mediadrive.clear_status(_legacy_status(env), devnode)
    return points


def upgrade(devnode, env=None, runner=subprocess.run, proc_mounts="/proc/mounts", log=print):
    """For an update with the drive plugged in: True when `devnode` was mounted the way a release before D152 did (its
    clips folder bound at /media/nxlx-clips) and that is now taken down, so its unit can be restarted and mount it the new
    way; False when there is nothing to do. The unmounts are plain ones: a drive in use (a clip held open) raises UsbError
    and is left as it was, working the old way, until it is plugged in again."""
    env = os.environ if env is None else env
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r" % devnode)
    legacy = _legacy_bind(env).rstrip("/")
    if not any(dev == devnode and p.rstrip("/") == legacy for dev, p in read_mounts(proc_mounts)):
        return False
    try:
        unmount(devnode, env=env, runner=runner, proc_mounts=proc_mounts, log=log, strict=True)
    except UsbError as e:
        raise UsbError("%s; %s was left as it was" % (e, devnode))
    return True


def forget_media_drive(env=None, proc_mounts="/proc/mounts"):
    """Remove this node's claim. Refused while the media drive is mounted: unplug it first (its unit then unmounts it)."""
    env = os.environ if env is None else env
    mnt = os.path.join(_run_dir(env), "mnt")
    busy = _ismount(_bind_dir(env)) or _ismount(_legacy_bind(env)) or mediadrive.read_status(_status_path(env)) is not None \
        or mediadrive.read_status(_legacy_status(env)) is not None or any(
        os.path.dirname(p.rstrip("/")) == mnt for _, p in read_mounts(proc_mounts))
    if busy:
        raise UsbError("the media drive is still in; unplug it, then run this again")
    return mediadrive.forget_claim(env.get("NXLX_STATE_DIR", DEFAULT_STATE), env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE))


def claim(devnode, force=False, env=None, runner=subprocess.run, proc_mounts="/proc/mounts", log=print,
          system_disks=None, node_name=None):
    """Make the stick at `devnode` this node's media drive (root only, from a terminal: `sudo nxlx-usb claim DEV`).

    The partition must be exFAT and labelled Nxx-MEDIA (or the older Nxx-CLIPS). It is unmounted if mounted, checked with fsck.exfat -p (which
    must pass), mounted writable at a private folder, given the marker with a new secret and a media folder, unmounted,
    and then mounted the normal way. The same secret goes into the node's root-only claim record. A stick whose marker
    names another node is refused unless `force`."""
    env = os.environ if env is None else env
    state = env.get("NXLX_STATE_DIR", DEFAULT_STATE)
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r (not a USB disk device node)" % devnode)
    _check_device(devnode, read_mounts(proc_mounts), system_disks)
    info = probe(devnode, runner)
    if not mediadrive.candidate(info):
        raise UsbError("%s is %s labelled %r; a media drive is exFAT labelled like N01-MEDIA"
                       % (devnode, info.get("TYPE") or "unformatted", info.get("LABEL", "")))
    label = info["LABEL"]
    node_id = mediadrive.own_node_id(state)
    if node_id is None:
        raise UsbError("this node has no id in %s yet; start the panel once (nxlx-web), then claim the stick" % state)
    with _Lock(env):
        if any(dev == devnode for dev, _ in read_mounts(proc_mounts)):
            unmount(devnode, env=env, runner=runner, proc_mounts=proc_mounts, log=log, strict=True)
            if any(dev == devnode for dev, _ in read_mounts(proc_mounts)):
                raise UsbError("%s is still mounted; unmount it first" % devnode)
        ok, why = mediadrive.fsck(devnode, runner, log)
        if not ok:
            raise UsbError("the stick did not pass its check (%s); repair it on a computer first" % why)
        peek = tempfile.mkdtemp(prefix=os.path.basename(devnode) + ".", dir=_private(env, "peek"))
        r = _mount(runner, "exfat", mount_options("exfat", True, _gid()), devnode, peek, log)
        if not _ok(r):
            _umount(runner, peek, log, lazy=True)
            _rmdir(peek)
            raise UsbError("mount failed: %s" % (r.stderr or r.stdout).strip())
        token = mediadrive.new_token()
        try:
            old = mediadrive.read_marker(peek)
            if old is not None and isinstance(old.get("node_id"), str) and old.get("node_id") != node_id and not force:
                raise UsbError("this stick is claimed by another node (%s); add --force to take it over"
                               % (old.get("node_name") or old.get("node_id")))
            if node_name is None:
                import socket
                node_name = socket.gethostname().split(".")[0]
            mediadrive.write_marker(peek, mediadrive.make_marker(node_id, node_name, label, token), retire_old=True)
            mediadrive.ensure_media_folder(peek)
            mediadrive.migrate_flat(peek, log=log)      # an older drive's flat clips folder moves into the layout
        except mediadrive.MediaDriveError as e:
            raise UsbError(str(e))
        finally:
            done = _umount(runner, peek, log)
            _rmdir(peek)
        if not done:
            raise UsbError("the stick could not be unmounted after the claim; pull it, plug it in and claim it again")
        try:
            mediadrive.write_claim(state, label, info.get("UUID", ""), token, root_dir=env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE),
                                   retire_old=True)
        except mediadrive.MediaDriveError as e:
            raise UsbError(str(e))
        log("claimed %s (%s) as this node's media drive" % (devnode, label))
        if mediadrive.OLD_LABEL.fullmatch(label):
            log("the label %s is the older one; to change it to %s without touching the files: sudo nxlx-usb relabel %s"
                % (label, mediadrive.new_label(label), devnode))
    # Out of the lock: the unit's own mount takes it. The unit mounts the stick, so unplugging it runs the unit's
    # ExecStop and ExecStopPost (a mount made here would belong to no unit and outlive the stick).
    unit = "nxlx-usb@%s.service" % os.path.basename(devnode)     # the kernel name, as the udev rule names it (%k)
    r = _run(runner, ["systemctl", "restart", unit], 22 * 60, log)
    if not _ok(r):
        raise UsbError("the stick is claimed, but %s did not start (%s); pull the stick and plug it in again"
                       % (unit, (r.stderr or r.stdout).strip()))
    status = mediadrive.read_status(_status_path(env)) or {}
    log("%s: %s" % (label, status.get("state") or "no status yet; look at: journalctl -u %s" % unit))
    return status.get("state")


def relabel(devnode, env=None, runner=subprocess.run, proc_mounts="/proc/mounts", log=print, system_disks=None):
    """Change the label of this node's claimed media drive from Nxx-CLIPS to Nxx-MEDIA (root only: `sudo nxlx-usb
    relabel DEV`). Only the label changes: no reformat, no copy. The drive must be this node's (a claim record with the
    drive's volume serial, and a marker with the record's secret). Under the lock it is unmounted, checked, given the
    new label with exfatlabel, mounted writable at a private folder where its marker takes the new label and the
    layout is made (an older flat clips folder is moved in), unmounted again, and the node's record takes the new
    label with the same secret. Run again after a stop half way, it finishes the rest."""
    env = os.environ if env is None else env
    state = env.get("NXLX_STATE_DIR", DEFAULT_STATE)
    root_dir = env.get("NXLX_ROOT_STATE_DIR", DEFAULT_ROOT_STATE)
    if not DEVNODE.match(devnode or ""):
        raise UsbError("refusing %r (not a USB disk device node)" % devnode)
    _check_device(devnode, read_mounts(proc_mounts), system_disks)
    info = probe(devnode, runner)
    if not mediadrive.candidate(info):
        raise UsbError("%s is %s labelled %r; a media drive is exFAT labelled like N01-CLIPS or N01-MEDIA"
                       % (devnode, info.get("TYPE") or "unformatted", info.get("LABEL", "")))
    label, uuid = info["LABEL"], info.get("UUID", "")
    record = mediadrive.read_record(root_dir)
    node_id = mediadrive.own_node_id(state)
    if record is None or node_id is None or not mediadrive.volume_matches(record, uuid) \
            or mediadrive.new_label(record["label"]) != mediadrive.new_label(label):
        raise UsbError("%s is not this node's media drive (claim it first: sudo nxlx-usb claim %s)" % (devnode, devnode))
    target = mediadrive.new_label(label)
    with _Lock(env):
        if any(dev == devnode for dev, _ in read_mounts(proc_mounts)):
            unmount(devnode, env=env, runner=runner, proc_mounts=proc_mounts, log=log, strict=True)
            if any(dev == devnode for dev, _ in read_mounts(proc_mounts)):
                raise UsbError("%s is still mounted; unmount it first" % devnode)
        ok, why = mediadrive.fsck(devnode, runner, log)
        if not ok:
            raise UsbError("the drive did not pass its check (%s); repair it on a computer first" % why)
        if label != target:
            done, why = mediadrive.set_label(devnode, target, runner, log)
            if not done:
                raise UsbError("the label was not changed (%s); the files are as they were" % why)
            log("label of %s changed from %s to %s" % (devnode, label, target))
        peek = tempfile.mkdtemp(prefix=os.path.basename(devnode) + ".", dir=_private(env, "peek"))
        r = _mount(runner, "exfat", mount_options("exfat", True, _gid()), devnode, peek, log)
        if not _ok(r):
            _umount(runner, peek, log, lazy=True)
            _rmdir(peek)
            raise UsbError("the label is %s now, but the drive could not be mounted to finish: %s; run this again"
                           % (target, (r.stderr or r.stdout).strip()))
        try:
            marker = mediadrive.read_marker(peek)
            if not mediadrive.marker_is_ours(marker, node_id, record):
                raise UsbError("the marker on %s is not this node's; nothing was changed but the label. Claim it again: "
                               "sudo nxlx-usb claim %s" % (devnode, devnode))
            mediadrive.write_marker(peek, dict(marker, label=target), retire_old=True)
            mediadrive.ensure_media_folder(peek)
            mediadrive.migrate_flat(peek, log=log)
        except mediadrive.MediaDriveError as e:
            raise UsbError(str(e))
        finally:
            closed = _umount(runner, peek, log)
            _rmdir(peek)
        if not closed:
            raise UsbError("the drive could not be unmounted after the change; pull it, plug it in and run this again")
        try:
            mediadrive.write_claim(state, target, uuid, record["token"], root_dir=root_dir, claimed=record.get("claimed"), retire_old=True)
        except mediadrive.MediaDriveError as e:
            raise UsbError(str(e))
        log("%s is now %s; its files were not touched" % (devnode, target))
    unit = "nxlx-usb@%s.service" % os.path.basename(devnode)
    r = _run(runner, ["systemctl", "restart", unit], 22 * 60, log)
    if not _ok(r):
        raise UsbError("the label is changed, but %s did not start (%s); pull the drive and plug it in again"
                       % (unit, (r.stderr or r.stdout).strip()))
    status = mediadrive.read_status(_status_path(env)) or {}
    log("%s: %s" % (target, status.get("state") or "no status yet; look at: journalctl -u %s" % unit))
    return status.get("state")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    try:
        if len(argv) == 2 and argv[0] == "mount":
            mount(argv[1])
        elif len(argv) == 2 and argv[0] == "unmount":
            unmount(argv[1])
        elif len(argv) in (2, 3) and argv[0] == "claim" and (len(argv) == 2 or argv[2] == "--force"):
            state = claim(argv[1], force=len(argv) == 3)
            if state != "in":
                return 1
        elif len(argv) == 2 and argv[0] == "upgrade":
            if not upgrade(argv[1]):
                return 3                     # nothing to do
        elif len(argv) == 2 and argv[0] == "relabel":
            if relabel(argv[1]) != "in":
                return 1
        elif argv in (["forget-media-drive"], ["forget-clip-stick"]):       # the older name stays as an alias
            gone = forget_media_drive()
            print("this node no longer expects a media drive" if gone else "this node had no media drive")
        elif argv == ["list"]:
            base = os.environ.get("NXLX_USB_BASE", DEFAULT_BASE)
            for dev, point in read_mounts():
                if os.path.dirname(point.rstrip("/")) == base.rstrip("/"):
                    print(dev, point)
        else:
            print("usage: nxlx-usb mount DEV | unmount DEV | list | claim DEV [--force] | relabel DEV | upgrade DEV | forget-media-drive (or forget-clip-stick)",
                  file=sys.stderr)
            return 2
    except (UsbError, OSError) as e:
        print("nxlx-usb: %s" % e, file=sys.stderr)
        return 1
    return 0
