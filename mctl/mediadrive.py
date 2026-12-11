# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The node's own media drive (D143, D152): one exFAT partition, labelled Nxx-MEDIA, whose media folder this node may write to.

Every USB partition is mounted read-only by mctl/usb.py. Exactly one gets a writable media folder: an exFAT partition
labelled Nxx-MEDIA (N01-MEDIA, N03-MEDIA) that root claimed on this node with `sudo nxlx-usb claim /dev/sdX2`. A claim
makes a random secret and writes it in two places: the marker on the drive and the claim record on the node, a file
only root can read. The node's id alone proves nothing (it is announced to the network), the label can be set on any
computer, and the sticks in use all report one USB serial, so the serial is never looked at.

A drive labelled Nxx-CLIPS (the name before D152) is still accepted, so a claimed drive keeps working after an upgrade.
`sudo nxlx-usb relabel /dev/sdX2` changes the label to Nxx-MEDIA without touching the files.

The layout of every media drive (made by a claim, and by the first mount of an older drive):

    nxlx-media-drive.json      the marker (below)
    README.txt                 what the folders are for
    media/                     the only folder the node reads and writes (bound at /media/nxlx-media)
        loops/  movies/  stills/  logos/  shaders/

The marker, `nxlx-media-drive.json` at the top of the partition, is a small JSON object:

    {"nxlx_media_drive": 1, "node_id": "<the node's 32 hex digit id>", "node_name": "nxlx-node-01",
     "label": "N01-MEDIA", "token": "<32 hex digits>", "claimed": "2026-11-17T12:00:00Z"}

The older marker `nxlx-clip-stick.json` (key `nxlx_clip_stick`) is read the same way and replaced by the new one the
first time the drive is mounted writable.

The claim record, `media-drive.json` in root's own folder (paths.ROOT_STATE_DIR, not the panel's state folder), mode 0600:
{"label", "uuid", "token", "claimed"} (uuid is the exFAT volume serial blkid reports, when it reports one). Beside it
`media-drive-label.json` (0644) holds only the label and the time, so the panel can say when the drive is missing
without reading the secret. The secret is never logged, never in the status file, never sent by the panel. Records
under the older names (`clip-stick.json`, `clip-stick-label.json`) are read too and written again under the new ones.

An older drive keeps its files in a flat `clips` folder at its top. On the first writable mount they are moved once
into the layout (see migrate_flat), by type and size only (no program is run on the drive's files): a picture goes to
stills; a video or sound larger than MOVIE_FALLBACK_BYTES (2 GiB) goes to movies; everything else goes to loops. The old
marker and claim record are kept so that an older release still knows the drive; relabel and a new claim retire them.

Nothing here ever makes a recovery file (D81) on a drive.
"""

import errno
import hmac
import json
import os
import re
import secrets
import stat
import subprocess
import tempfile
import time

from . import paths

LABEL = re.compile(r"^N[0-9]{2}-MEDIA$")
OLD_LABEL = re.compile(r"^N[0-9]{2}-CLIPS$")          # the label before D152: still accepted
MARKER = "nxlx-media-drive.json"
OLD_MARKER = "nxlx-clip-stick.json"
FORMAT = 1
MARKER_MAX = 4096
MEDIA_FOLDER = "media"                    # the one folder of the drive that is bound for the panel
OLD_CLIP_FOLDER = "clips"                 # the flat folder of a drive made before D152
README = "README.txt"
NODE_ID = re.compile(r"^[0-9a-f]{32}$")
TOKEN = re.compile(r"^[0-9a-f]{32}$")
NODE_ID_FILE = "node-id"                  # the same file mctl/fleet.py keeps (D127)
CLAIM_FILE = "media-drive.json"           # in root's folder (paths.ROOT_STATE_DIR), 0600: the label, the volume uuid and the secret
OLD_CLAIM_FILE = "clip-stick.json"
LABEL_FILE = "media-drive-label.json"     # in the state folder, 0644: the label only, for the panel
OLD_LABEL_FILE = "clip-stick-label.json"
DEFAULT_STATUS = os.path.join(paths.USB_DIR, "media-drive.json")    # written by the mounter (root) for the panel
DEFAULT_MEDIA_BIND = "/media/nxlx-media"  # the drive's media folder, bound here; the only writable place of any drive
# fsck.exfat (exfatprogs) exit codes: 0 no errors, 1 errors corrected. Anything else (errors left, an operational
# error, a syntax error) means the drive is not known to be sound, so it is mounted read-only.
FSCK_OK = (0, 1)
FSCK_SECONDS = 600
LABEL_SECONDS = 60

# The folders of media/, in the order the panel shows them, with the title and the file types each holds.
VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".wmv")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".gif")
AUDIO_EXTENSIONS = (".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".opus")
FOLDERS = ("loops", "movies", "stills", "logos", "shaders")
TITLES = {"loops": "Loops", "movies": "Movies", "stills": "Stills", "logos": "Logos", "shaders": "Shaders"}
EXTENSIONS = {"loops": VIDEO_EXTENSIONS + AUDIO_EXTENSIONS, "movies": VIDEO_EXTENSIONS + AUDIO_EXTENSIONS,
              "stills": IMAGE_EXTENSIONS, "logos": (".png", ".svg"), "shaders": (".fs",)}
PLAYABLE_FOLDERS = ("loops", "movies", "stills", "logos")      # what the player can show as a file (an SVG is laid over, not played)
MOVIE_FALLBACK_BYTES = 2 * 1024 * 1024 * 1024    # a video or sound larger than this goes to movies when an old drive is moved
MIGRATE_SECONDS = 120                     # the move out of the old clips folder stops after this long (it is inside the unit's start time)
MIGRATE_MAX_FILES = 5000

README_TEXT = """This is a media drive for an NXLX node.

Put your files in the folders inside "media". The node reads and writes only that folder.

  media/loops     short clips that repeat
  media/movies    long videos
  media/stills    pictures
  media/logos     PNG or SVG pictures with transparency, to lay over the picture
  media/shaders   ISF shader files (.fs); the node checks each one before it plays

Do not rename or remove nxlx-media-drive.json. The node uses it to know this is its drive.
A folder named "clips" at the top of an older drive is emptied into these folders the first time the node
mounts the drive (pictures to stills, files over 2 GiB to movies, the rest to loops). Files in it that are
not media, and its subfolders, stay in "clips". Apart from that, the node never shows or changes anything
outside "media".
"""


class MediaDriveError(Exception):
    pass


def label_ok(label):
    return isinstance(label, str) and bool(LABEL.fullmatch(label) or OLD_LABEL.fullmatch(label))


def new_label(label):
    """The N01-MEDIA label for an N01-MEDIA or N01-CLIPS label; None for anything else."""
    m = re.fullmatch(r"N([0-9]{2})-(?:MEDIA|CLIPS)", label) if isinstance(label, str) else None
    return "N%s-MEDIA" % m.group(1) if m else None


def candidate(info):
    """True for a partition that could be a media drive: exFAT with an Nxx-MEDIA (or older Nxx-CLIPS) label. Only the
    claim decides."""
    return info.get("TYPE") == "exfat" and label_ok(info.get("LABEL"))


def own_node_id(state_dir):
    """This node's id from the state folder, or None. Only read here, never made (the panel makes it, fleet.py)."""
    try:
        fd = os.open(os.path.join(state_dir, NODE_ID_FILE), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(fd, "r", encoding="ascii") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):       # a pipe or a device would hang or lie
                return None
            text = f.read(64).strip()
    except (OSError, UnicodeDecodeError):
        return None
    return text if NODE_ID.fullmatch(text) else None


def _read_small_json(path, limit, private=False):
    """A JSON object from a regular file of at most `limit` bytes, never through a link; None otherwise. With
    `private`, the file must also belong to this process's user and give nothing to its group or others."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            return None
        if private and (st.st_uid != os.geteuid() or st.st_mode & 0o077):
            return None
        raw = os.read(fd, limit + 1)
    except OSError:
        return None
    finally:
        os.close(fd)
    if len(raw) > limit:
        return None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def read_marker(point):
    """The marker at the top of a mounted partition, or None. The drive is untrusted: nothing in it is run, and only
    four fields are compared. The older marker file (key nxlx_clip_stick) is read as the same thing."""
    data = _read_small_json(os.path.join(point, MARKER), MARKER_MAX)
    old = _read_small_json(os.path.join(point, OLD_MARKER), MARKER_MAX)
    if old is not None and "nxlx_media_drive" not in old and "nxlx_clip_stick" in old:
        old = dict(old, nxlx_media_drive=old["nxlx_clip_stick"])
        del old["nxlx_clip_stick"]
    if data is not None and (old is None or _mtime(point, MARKER) >= _mtime(point, OLD_MARKER)):
        return data
    return old if old is not None else data


def _mtime(point, name):
    try:
        return os.stat(os.path.join(point, name)).st_mtime_ns
    except OSError:
        return 0


def has_new_marker(point):
    """The new marker is there and is not older than the old one (an older release that claimed the drive again after a
    rollback wrote the old one last: then the new one is stale and is written again from it)."""
    return (_read_small_json(os.path.join(point, MARKER), MARKER_MAX) is not None
            and _mtime(point, MARKER) >= _mtime(point, OLD_MARKER))


def _same_secret(a, b):
    return isinstance(a, str) and isinstance(b, str) and bool(TOKEN.fullmatch(a)) and bool(TOKEN.fullmatch(b)) \
        and hmac.compare_digest(a.encode("ascii"), b.encode("ascii"))


def marker_matches(marker, node_id, label, record, uuid=None):
    """True only when the marker is format 1, names this node's id and the partition's label, and carries the secret
    of `record` (the node's claim record, None when there is none) on a partition with the record's label and uuid."""
    ok = (isinstance(marker, dict) and type(marker.get("nxlx_media_drive")) is int and marker.get("nxlx_media_drive") == FORMAT
          and isinstance(node_id, str) and NODE_ID.fullmatch(node_id) is not None
          and marker.get("node_id") == node_id and label_ok(label) and marker.get("label") == label)
    return ok and record_matches(record, label, uuid) and _same_secret(marker.get("token"), record.get("token"))


def record_matches(record, label, uuid):
    """The claim record is for this partition: same label, and the same volume uuid when the claim saw one."""
    if not isinstance(record, dict) or not label_ok(label) or record.get("label") != label or not TOKEN.fullmatch(str(record.get("token", ""))):
        return False
    return volume_matches(record, uuid)


def volume_matches(record, uuid):
    want = record.get("uuid") or ""
    return not want or want == (uuid or "")


def marker_is_ours(marker, node_id, record):
    """The marker names this node and carries the record's secret, whatever label it has (used while a label is changed)."""
    return (isinstance(marker, dict) and type(marker.get("nxlx_media_drive")) is int and marker.get("nxlx_media_drive") == FORMAT
            and isinstance(node_id, str) and marker.get("node_id") == node_id and isinstance(record, dict)
            and _same_secret(marker.get("token"), record.get("token")))


def make_marker(node_id, node_name, label, token, now=None):
    if not (isinstance(node_id, str) and NODE_ID.fullmatch(node_id)):
        raise MediaDriveError("this node has no id yet (start the panel once, then claim the drive)")
    if not label_ok(label):
        raise MediaDriveError("the label %r is not Nxx-MEDIA" % label)
    if not (isinstance(token, str) and TOKEN.fullmatch(token)):
        raise MediaDriveError("no secret for the claim")
    name = re.sub(r"[^A-Za-z0-9._-]", "", node_name or "")[:63]
    return {"nxlx_media_drive": FORMAT, "node_id": node_id, "node_name": name, "label": label, "token": token,
            "claimed": _stamp(now)}


def new_token():
    return secrets.token_hex(16)


def _stamp(now=None):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() if now is None else now))


def fsync_dir(path):
    """Flush a folder's entries (a rename) to the disk. Errors are passed over: the file itself was synced."""
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def write_file(folder, name, data, mode=None):
    """Write `data` (bytes) as folder/name: a hidden temporary name, fsync, rename over the old one, then fsync the
    folder, so a pulled drive or a power cut leaves the old file or the new one, never half of one. `mode` is set on
    the temporary file before any byte is written (not on exFAT, which has no modes)."""
    fd, tmp = tempfile.mkstemp(prefix="." + name + ".", suffix=".tmp", dir=folder)    # 0600 from the start
    try:
        if mode is not None:
            os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, os.path.join(folder, name))
        tmp = None
    finally:
        if tmp is not None:
            try:
                os.unlink(tmp)
            except OSError:
                pass
    fsync_dir(folder)


def write_marker(point, marker, retire_old=False):
    """The marker under its present name. The older marker file stays (an older release still knows the drive by it)
    unless `retire_old`, which takes it away after the new one is safely written (a claim or a relabel)."""
    write_file(point, MARKER, (json.dumps(marker, indent=1, sort_keys=True) + "\n").encode("utf-8"))
    if retire_old:
        try:
            os.unlink(os.path.join(point, OLD_MARKER))
            fsync_dir(point)
        except OSError:
            pass


# --- the layout ---------------------------------------------------------------------------------------------------------
def _real_folder(path):
    return not os.path.islink(path) and os.path.isdir(path)


def ensure_media_folder(point):
    """media/ and its five folders on the drive, and the README at the top (each made when missing). A link or a file
    at any of those names is refused. Returns the media folder's path."""
    media = os.path.join(point, MEDIA_FOLDER)
    for path in [media] + [os.path.join(media, f) for f in FOLDERS]:
        try:
            os.mkdir(path, 0o775)
            fsync_dir(os.path.dirname(path))
        except FileExistsError:
            pass
        if not _real_folder(path):
            raise MediaDriveError("%s on the drive is not a folder" % os.path.relpath(path, point))
    readme = os.path.join(point, README)
    if not os.path.lexists(readme):
        write_file(point, README, README_TEXT.encode("utf-8"))
    return media


def has_media_folder(point):
    return _real_folder(os.path.join(point, MEDIA_FOLDER))


def has_old_clips(point):
    return _real_folder(os.path.join(point, OLD_CLIP_FOLDER))


def folder_for(path, name):
    """stills, movies or loops for one file of an older drive's flat folder, by type and size only (no program is run
    on a file of the drive): a picture goes to stills; a video or sound larger than MOVIE_FALLBACK_BYTES goes to
    movies; the rest goes to loops."""
    if name.lower().endswith(IMAGE_EXTENSIONS):
        return "stills"
    try:
        return "movies" if os.stat(path).st_size > MOVIE_FALLBACK_BYTES else "loops"
    except OSError:
        return "loops"


def _free_name(folder, name):
    if not os.path.lexists(os.path.join(folder, name)):
        return name
    stem, ext = os.path.splitext(name)
    n = 2
    while os.path.lexists(os.path.join(folder, "%s (%d)%s" % (stem, n, ext))):
        n += 1
    return "%s (%d)%s" % (stem, n, ext)


def migrate_flat(point, log=print, clock=time.monotonic, budget=None):
    """Move the media files of an older drive's flat `clips` folder (at the top of the drive) into the layout, once. Only
    plain files with a media extension move; each is renamed (no copy), so a power cut leaves every file in one place or
    the other. Anything else (other files, hidden files, links, subfolders) stays where it is, and the old folder is
    removed only when it is empty. The move stops after MIGRATE_SECONDS (or MIGRATE_MAX_FILES files) so that it stays
    inside the unit's start time; what is left moves at the next mount. A name taken in the target gets " (2)" and the
    log says so. Returns {"moved", "left"}."""
    old = os.path.join(point, OLD_CLIP_FOLDER)
    if not has_old_clips(point):
        return {"moved": 0, "left": 0}
    deadline = clock() + (MIGRATE_SECONDS if budget is None else budget)      # the budget starts before anything is listed
    media = ensure_media_folder(point)
    moved = left = 0
    allowed = VIDEO_EXTENSIONS + IMAGE_EXTENSIONS + AUDIO_EXTENSIONS
    try:
        names = sorted(os.listdir(old), key=str.lower)
    except OSError as e:
        raise MediaDriveError("the older clips folder could not be read: %s" % (e.strerror or e))
    stopped = False
    for name in names:
        src = os.path.join(old, name)
        if name.startswith(".") or not name.lower().endswith(allowed) or os.path.islink(src) or not os.path.isfile(src):
            left += 1
            continue
        if moved >= MIGRATE_MAX_FILES or clock() > deadline:
            stopped = True
            left += 1
            continue
        target = os.path.join(media, folder_for(src, name))
        final = _free_name(target, name)
        try:
            os.rename(src, os.path.join(target, final))
        except OSError as e:
            log("could not move %s into %s: %s" % (name, os.path.basename(target), e.strerror or e))
            left += 1
            continue
        if final != name:
            log("%s was renamed to %s while it moved into %s, because that name was taken" % (name, final, os.path.basename(target)))
        moved += 1
    for folder in {old, media} | {os.path.join(media, f) for f in FOLDERS}:
        fsync_dir(folder)
    try:
        os.rmdir(old)
        fsync_dir(point)
    except OSError:
        pass
    if stopped:
        log("the move out of the older clips folder stopped at its time limit; the rest moves at the next mount")
    if moved or left:
        log("moved %d file(s) from the older clips folder into the media folder (%d left where they were)" % (moved, left))
    return {"moved": moved, "left": left}


def fsck(devnode, runner, log=print):
    """Run `fsck.exfat -p` (repair what is safe to repair, ask nothing) on an unmounted partition.
    Returns (ok, why): ok is True for exit 0 or 1."""
    try:
        r = runner(["fsck.exfat", "-p", devnode], capture_output=True, text=True, timeout=FSCK_SECONDS)
    except FileNotFoundError:
        return False, "fsck.exfat is not installed (package exfatprogs)"
    except subprocess.TimeoutExpired:
        log("fsck.exfat on %s did not finish in %d s and was stopped" % (devnode, FSCK_SECONDS))
        return False, "the check did not finish in %d minutes" % (FSCK_SECONDS // 60)
    except OSError as e:
        return False, "fsck.exfat could not run: %s" % (e.strerror or e)
    if r.returncode == 127:
        return False, "fsck.exfat is not installed (package exfatprogs)"
    if r.returncode in FSCK_OK:
        if r.returncode == 1:
            log("fsck.exfat corrected errors on %s" % devnode)
        return True, ""
    tail = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()[-1:] or [""]
    return False, "fsck.exfat exit %d: %s" % (r.returncode, tail[0][:200])


def set_label(devnode, label, runner, log=print):
    """Change the volume label of an unmounted exFAT partition with exfatlabel (exfatprogs), or tune.exfat -L. Only the
    label field changes: the files, the volume serial and the clusters are not touched. Returns (ok, why)."""
    if not LABEL.fullmatch(label or ""):
        return False, "%r is not an Nxx-MEDIA label" % label
    last = "exfatlabel is not installed (package exfatprogs)"
    for cmd in (["exfatlabel", devnode, label], ["tune.exfat", "-L", label, devnode]):
        try:
            r = runner(cmd, capture_output=True, text=True, timeout=LABEL_SECONDS)
        except FileNotFoundError:
            continue
        except subprocess.TimeoutExpired:
            return False, "%s did not finish in %d s" % (cmd[0], LABEL_SECONDS)
        except OSError as e:
            return False, "%s could not run: %s" % (cmd[0], e.strerror or e)
        if r.returncode == 0:
            return True, ""
        if r.returncode == 127:
            continue
        tail = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()[-1:] or [""]
        last = "%s exit %d: %s" % (cmd[0], r.returncode, tail[0][:200])
        break
    return False, last


# --- the mounter's status and the node's claim -------------------------------------------------------------------------
def write_status(path, status):
    """The status for the panel: {"device", "label", "state": checking|in|read-only|no-media|not-accepted, "why",
    "since"}. Never the secret."""
    folder = os.path.dirname(path)
    os.makedirs(folder, mode=0o755, exist_ok=True)
    clean = {k: status.get(k) for k in ("device", "label", "state", "why")}
    clean["since"] = int(time.time())
    write_file(folder, os.path.basename(path), (json.dumps(clean, sort_keys=True) + "\n").encode("utf-8"), mode=0o644)


def read_status(path):
    return _read_small_json(path, MARKER_MAX) if path else None


def clear_status(path, devnode=None):
    """Remove the status file (only the one for `devnode` when given)."""
    if devnode is not None:
        st = read_status(path)
        if st is None or st.get("device") != devnode:
            return False
    try:
        os.unlink(path)
        return True
    except OSError:
        return False


def read_record(root_dir):
    """The claim record from root's folder, only when it is a small regular file of this process's user (root on a node)
    that its group and others cannot read or write; else None, and the node has no media drive. The file of the older
    name is read when the new one is not there, and the newer of the two when both are."""
    found = []
    for name in (CLAIM_FILE, OLD_CLAIM_FILE):
        path = os.path.join(root_dir, name)
        data = _read_small_json(path, MARKER_MAX, private=True)
        if data is not None and label_ok(data.get("label")) and TOKEN.fullmatch(str(data.get("token", ""))):
            try:
                found.append((os.stat(path).st_mtime_ns, data))
            except OSError:
                pass
    if not found:
        return None
    # Both names can be there (the old one is kept for a rollback). A rollback, a new claim, then an upgrade leaves a
    # new file older than the old one the older release wrote last, so the newer file is the node's claim.
    return max(found, key=lambda f: f[0])[1] if len(found) > 1 else found[0][1]


def record_is_old(root_dir):
    """True when the claim is only under the older file name (it is written again under the new one at the next mount)."""
    new = _read_small_json(os.path.join(root_dir, CLAIM_FILE), MARKER_MAX, private=True)
    old = _read_small_json(os.path.join(root_dir, OLD_CLAIM_FILE), MARKER_MAX, private=True)
    if new is None:
        return old is not None
    if old is None:
        return False
    try:        # both: the old one is the claim when it is the newer file and holds another secret (a rollback and a new claim)
        newer = os.stat(os.path.join(root_dir, OLD_CLAIM_FILE)).st_mtime_ns > os.stat(os.path.join(root_dir, CLAIM_FILE)).st_mtime_ns
    except OSError:
        return False
    return newer and old.get("token") != new.get("token")


def _root_folder(root_dir):
    """Root's folder, made 0700 when missing; it must be a folder (no link) of this process's user that no one else can
    write. Its parent is root's, so nothing else could have put a name there."""
    try:
        os.mkdir(root_dir, 0o700)
    except FileExistsError:
        pass
    except OSError as e:
        raise MediaDriveError("%s could not be made: %s" % (root_dir, e.strerror or e))
    try:
        st = os.lstat(root_dir)
    except OSError as e:
        raise MediaDriveError("%s could not be read: %s" % (root_dir, e.strerror or e))
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o022:
        raise MediaDriveError("%s is not a folder of this user's that only this user can write" % root_dir)


def same_drive(record, label, uuid):
    """The partition is the claimed drive, whether its label is the old Nxx-CLIPS or the new Nxx-MEDIA: the same number
    and the same volume. This keeps a drive locked while a relabel is half done."""
    return (isinstance(record, dict) and label_ok(label) and label_ok(record.get("label"))
            and new_label(label) == new_label(record["label"]) and bool(TOKEN.fullmatch(str(record.get("token", ""))))
            and volume_matches(record, uuid))


def write_claim(state_dir, label, uuid, token, now=None, *, root_dir, claimed=None, retire_old=False):
    """The secret record goes into root's folder, the label (for the panel) into the state folder. The label is written
    first and taken back if the record cannot be written, so the panel never reports "none" for a claim that exists.
    Files under the older names stay (an older release reads them) unless `retire_old`. `claimed` keeps an earlier time."""
    stamp = claimed if isinstance(claimed, str) and claimed else _stamp(now)
    _root_folder(root_dir)
    write_file(state_dir, LABEL_FILE, (json.dumps({"label": label, "claimed": stamp}, sort_keys=True) + "\n").encode("utf-8"),
               mode=0o644)
    try:
        write_file(root_dir, CLAIM_FILE, (json.dumps({"label": label, "uuid": uuid or "", "token": token, "claimed": stamp},
                                                      sort_keys=True) + "\n").encode("utf-8"), mode=0o600)
    except BaseException:
        try:
            os.unlink(os.path.join(state_dir, LABEL_FILE))
        except OSError:
            pass
        raise
    if retire_old:
        for folder, name in ((root_dir, OLD_CLAIM_FILE), (state_dir, OLD_LABEL_FILE)):
            try:
                os.unlink(os.path.join(folder, name))
            except OSError:
                pass


def claimed_label(state_dir):
    """The label of this node's claimed media drive, as the panel may know it: from the public label file only (the
    record is in root's folder, which the panel cannot see). None when no drive is claimed."""
    for name in (LABEL_FILE, OLD_LABEL_FILE):
        data = _read_small_json(os.path.join(state_dir, name), MARKER_MAX)
        if data is not None and label_ok(data.get("label")):
            return data["label"]
    return None


def forget_claim(state_dir, root_dir):
    gone = False
    try:       # J-178: forgetting also ends the move out of the panel's folder: an old claim it kept is never imported
        _root_folder(root_dir)
        os.close(os.open(os.path.join(root_dir, paths.ROOT_STATE_MARKER), os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600))
    except (OSError, MediaDriveError):
        pass
    for folder, name in ((root_dir, CLAIM_FILE), (root_dir, OLD_CLAIM_FILE), (state_dir, LABEL_FILE), (state_dir, OLD_LABEL_FILE)):
        try:
            os.unlink(os.path.join(folder, name))
            gone = True
        except FileNotFoundError:
            pass
    return gone


MISSING_TEXT = ("The media drive %s is not plugged in. The library shows the test clips on the node's SD card; "
                "plug the drive in to see and add your media.")
CHECKING_STALE = FSCK_SECONDS + MIGRATE_SECONDS + 300      # a "checking" status older than this was left by a unit that was killed
DEVNODE = re.compile(r"^/dev/sd[a-z]{1,2}[0-9]{0,2}$")
CHECKING_TEXT = ("Checking the media drive %s. The library shows the test clips on the node's SD card until the check "
                 "is done.")
READ_ONLY_TEXT = ("The media drive %s is in but read only (%s). Its files play; to add files, check the drive on a "
                  "computer and plug it in again.")
NOT_ACCEPTED_TEXT = ("The media drive %s is plugged in but was not accepted (its marker does not match this node). "
                     "Claim it again with: sudo nxlx-usb claim %s")
NO_MEDIA_TEXT = ("The media drive %s is in but has no media folder and is read only (%s). The library shows the test "
                 "clips on the node's SD card.")


class Chooser:
    """Which folder is the node's media folder right now: the media drive's media folder (always at `bind_dir`) while the
    mounter says it is there and it is a mount point, else the SD folder. Asked on every use of the media folder, so it
    is cached for a moment; nothing here raises. The status file names no path: it cannot point the panel elsewhere."""

    def __init__(self, sd_dir, bind_dir, state_dir, status_path=DEFAULT_STATUS, clock=time.monotonic, ttl=1.0,
                 ismount=os.path.ismount, now=time.time, exists=os.path.exists):
        self.sd_dir, self.bind_dir, self.state_dir, self.status_path = sd_dir, bind_dir, state_dir, status_path
        self.clock, self.ttl, self.ismount, self.now, self.exists = clock, ttl, ismount, now, exists
        self._cache = (None, None)

    def _live(self, st):
        """A status the mounter could still stand behind: its device is there and, while checking, it is not older
        than the longest check (a unit killed mid-check never cleared it)."""
        dev = st.get("device")
        if not (isinstance(dev, str) and DEVNODE.fullmatch(dev) and self.exists(dev)):
            return False
        if st.get("state") == "checking":
            since = st.get("since")
            return type(since) is int and 0 <= self.now() - since <= CHECKING_STALE
        return True

    def claimed(self):
        return claimed_label(self.state_dir) is not None if self.state_dir else False

    def _look(self):
        st = read_status(self.status_path)
        if st is not None and label_ok(st.get("label")) and self._live(st):
            label, state, why = st["label"], st.get("state"), str(st.get("why") or "")[:200]
            if state == "checking":
                return self.sd_dir, {"state": "checking", "label": label, "text": CHECKING_TEXT % label}
            if state == "not-accepted":
                return self.sd_dir, {"state": "not-accepted", "label": label, "text": NOT_ACCEPTED_TEXT % (label, st["device"])}
            if state == "no-media":
                return self.sd_dir, {"state": "no-media", "label": label, "text": NO_MEDIA_TEXT % (label, why or "not checked clean")}
            if state in ("in", "read-only"):
                try:
                    there = (not os.path.islink(self.bind_dir) and os.path.isdir(self.bind_dir)
                             and os.path.realpath(self.bind_dir) == self.bind_dir and self.ismount(self.bind_dir))
                except (OSError, TypeError, ValueError):
                    there = False
                if there and state == "in":
                    return self.bind_dir, {"state": "in", "label": label, "text": ""}
                if there:
                    return self.bind_dir, {"state": "read-only", "label": label,
                                           "text": READ_ONLY_TEXT % (label, why or "it was not checked clean")}
        label = claimed_label(self.state_dir) if self.state_dir else None
        if label is not None:
            return self.sd_dir, {"state": "missing", "label": label, "text": MISSING_TEXT % label}
        return self.sd_dir, {"state": "none", "label": None, "text": ""}

    def choose(self):
        """(folder, state) read together, so one operation sees one answer."""
        now = self.clock()
        stamp, value = self._cache
        if stamp is None or now - stamp >= self.ttl:
            value = self._look()
            self._cache = (now, value)
        return value[0], dict(value[1])

    def media_dir(self):
        return self.choose()[0]

    def state(self):
        return self.choose()[1]


REFUSE_TEXT = {
    "missing": "The media drive is not plugged in, so nothing was stored. Plug it in and try again.",
    "checking": "The media drive is still being checked, so nothing was stored. Try again in a minute.",
    "read-only": "The media drive is read only, so nothing was stored. Check it on a computer and plug it in again.",
    "no-media": "The media drive has no media folder and is read only, so nothing was stored.",
    "not-accepted": "The media drive was not accepted by this node, so nothing was stored. Claim it again, then try again.",
}


def is_unsupported(err):
    """An OSError meaning the filesystem has no hard links or no modes (exFAT, FAT)."""
    return isinstance(err, OSError) and err.errno in (errno.EPERM, errno.EOPNOTSUPP, errno.ENOTSUP, errno.EMLINK, errno.ENOSYS)
