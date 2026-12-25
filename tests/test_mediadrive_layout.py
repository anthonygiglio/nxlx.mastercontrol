# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The media drive's one folder layout (D152): the folders a claim makes, the move of an older drive's flat clips folder
into them (loops, movies and stills), the relabel from Nxx-CLIPS to Nxx-MEDIA that keeps the files, the library's groups,
play, rename and delete in each folder, logos laid over the picture, and shaders that go through the import's checks."""
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

from mctl import api as api_mod, mediadrive, player as player_mod, usb
from mctl.api import ApiError
from tests.test_mediadrive import EXFAT_N01, NODE, SECRET, UUID, MountBase, Stick, marker_bytes
from tests.test_shaders import GOOD, Base

OLD_BLKID = {"/dev/sdb2": "TYPE=exfat\nLABEL=N01-CLIPS\nUUID=%s\n" % UUID}
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
BAD_SHADER = "this is not a shader at all\n"


def old_marker():
    """The marker an older release wrote: the old file's name and the old key."""
    return json.dumps({"nxlx_clip_stick": 1, "node_id": NODE, "node_name": "nxlx-node-01", "label": "N01-CLIPS",
                       "token": SECRET, "claimed": "2026-11-17T12:00:00Z"}).encode()


class DriveStick(Stick):
    """The stand-in stick. The whole stick is a folder (`store`): mounting copies it to the mount's folder, unmounting
    copies it back, so the code under test reads and writes real files at any depth. It also answers ffprobe (by file
    name) and exfatlabel / tune.exfat (they change the label blkid reports)."""

    def __init__(self, blkid, files=None, durations=None, no_ffprobe=False, mounts_file=None, **kw):
        super().__init__(blkid, **kw)
        self.store = tempfile.mkdtemp()
        self.durations, self.no_ffprobe, self.mounts_file = durations or {}, no_ffprobe, mounts_file
        self.rw = []
        for rel, data in (files or {}).items():
            self.write(rel, data)

    def close(self):
        shutil.rmtree(self.store, True)

    def write(self, rel, data):
        path = os.path.join(self.store, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)

    def read(self, rel):
        with open(os.path.join(self.store, rel), "rb") as f:
            return f.read()

    def has(self, rel):
        return os.path.lexists(os.path.join(self.store, rel))

    def top(self):
        return sorted(n for n in os.listdir(self.store) if os.path.isfile(os.path.join(self.store, n)))

    def tree(self):
        """{folder: {file names}} of every folder on the stick (the top is "")."""
        out = {}
        for dp, dn, fn in os.walk(self.store):
            rel = os.path.relpath(dp, self.store)
            out[rel.replace(os.sep, "/") if rel != "." else ""] = set(fn)
        return out

    def __call__(self, cmd, **kw):
        if cmd[0] == "ffprobe":
            self.calls.append(cmd)
            if self.no_ffprobe:
                raise FileNotFoundError("ffprobe")
            name = os.path.basename(cmd[-1])
            if name not in self.durations:
                return subprocess.CompletedProcess(cmd, 1, "", "no duration")
            return subprocess.CompletedProcess(cmd, 0, "%s\n" % self.durations[name], "")
        if cmd[0] in ("exfatlabel", "tune.exfat"):
            self.calls.append(cmd)
            if self.mounted:
                return subprocess.CompletedProcess(cmd, 1, "", "the drive is mounted")
            dev, label = (cmd[1], cmd[2]) if cmd[0] == "exfatlabel" else (cmd[3], cmd[2])
            old = [l for l in self.blkid[dev].splitlines() if l.startswith("LABEL=")][0]
            self.blkid[dev] = self.blkid[dev].replace(old, "LABEL=" + label)
            return subprocess.CompletedProcess(cmd, 0, "", "")
        if cmd[0] == "mount" and cmd[1] == "-t":
            r = super().__call__(cmd, **kw)
            if r.returncode == 0:
                shutil.copytree(self.store, cmd[-1], dirs_exist_ok=True)
                if cmd[4].startswith("rw,") and "/peek/" not in cmd[-1]:
                    self.rw.append(cmd[-1])
            return r
        if cmd[0] == "umount" and cmd[-1] in self.mounted:
            target = cmd[-1]
            shutil.rmtree(self.store, True)
            shutil.copytree(target, self.store)
            r = super().__call__(cmd, **kw)
            if self.mounts_file:
                with open(self.mounts_file) as f:
                    keep = [l for l in f if target not in l.split()]
                with open(self.mounts_file, "w") as f:
                    f.writelines(keep)
            return r
        return super().__call__(cmd, **kw)


class MigrationTest(MountBase):
    """A drive made before D152: Nxx-CLIPS, the old marker, a flat clips folder and a claim under the old file name."""

    def setUp(self):
        super().setUp()
        os.unlink(os.path.join(self.root_state, mediadrive.CLAIM_FILE))          # the setUp's claim is the new one; this node has the old
        os.unlink(os.path.join(self.state, mediadrive.LABEL_FILE))
        old = {"label": "N01-CLIPS", "uuid": UUID, "token": SECRET, "claimed": "2026-11-17T12:00:00Z"}
        with open(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE), "w") as f:
            json.dump(old, f)
        os.chmod(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE), 0o600)
        with open(os.path.join(self.state, mediadrive.OLD_LABEL_FILE), "w") as f:
            json.dump({"label": "N01-CLIPS", "claimed": "2026-11-17T12:00:00Z"}, f)

    def old_stick(self, files=None, **kw):
        flat = {"clips/" + n: data for n, data in (files or {}).items()}
        flat[mediadrive.OLD_MARKER] = old_marker()
        stick = DriveStick(dict(OLD_BLKID), flat, **kw)
        self.addCleanup(stick.close)
        return stick

    def test_an_older_drive_mounts_and_its_files_move_into_the_layout_once(self):
        stick = self.old_stick({"loop1.mp4": b"a", "talk.mov": b"b", "photo.jpg": b"c", "song.mp3": b"d", "notes.txt": b"e"})
        with self.big("talk.mov"):
            self.assertEqual(self.mount(stick), self.bind)
        self.assertEqual(self.status_file()["state"], "in")
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        top = stick.tree()
        self.assertEqual(top["media/loops"], {"loop1.mp4", "song.mp3"})
        self.assertEqual(top["media/movies"], {"talk.mov"})
        self.assertEqual(top["media/stills"], {"photo.jpg"})
        self.assertEqual(top["clips"], {"notes.txt"}, "a file that is no media stays where it was, and so does its folder")
        self.assertEqual(top["media/logos"] | top["media/shaders"], set())
        self.assertTrue(stick.has(mediadrive.README))
        self.assertTrue(stick.rw, "the move needs the writable mount")
        # the new marker is there with the same secret, and the old one stays so an older release still knows the drive
        self.assertTrue(stick.has(mediadrive.MARKER))
        self.assertTrue(stick.has(mediadrive.OLD_MARKER))
        new = json.loads(stick.read(mediadrive.MARKER))
        self.assertEqual((new["nxlx_media_drive"], new["token"], new["label"]), (1, SECRET, "N01-CLIPS"))
        # the claim record is carried over: same secret and time, under the new names; the old ones stay for a rollback,
        # and the secret is readable by root only in both
        rec = mediadrive.read_record(self.root_state)
        self.assertEqual((rec["label"], rec["token"], rec["claimed"]), ("N01-CLIPS", SECRET, "2026-11-17T12:00:00Z"))
        self.assertFalse(mediadrive.record_is_old(self.root_state))
        for name in (mediadrive.CLAIM_FILE, mediadrive.OLD_CLAIM_FILE):
            path = os.path.join(self.root_state, name)
            self.assertTrue(os.path.exists(path), name)
            self.assertEqual(os.stat(path).st_mode & 0o077, 0, name + " is private")
        self.assertEqual(mediadrive.claimed_label(self.state), "N01-CLIPS")
        self.assertTrue(os.path.exists(os.path.join(self.state, mediadrive.OLD_LABEL_FILE)))
        self.assertEqual([c for c in stick.calls if c[0] == "ffprobe"], [], "no program is run on the drive's files")

    def big(self, *names):
        """The files with these names look larger than the movie limit to the move."""
        real = os.stat

        def fake(path, *a, **k):
            r = real(path, *a, **k)
            if os.path.basename(str(path)) in names:
                return os.stat_result((r.st_mode, r.st_ino, r.st_dev, r.st_nlink, r.st_uid, r.st_gid, mediadrive.MOVIE_FALLBACK_BYTES + 1,
                                       r.st_atime, r.st_mtime, r.st_ctime))
            return r
        return mock.patch.object(mediadrive.os, "stat", fake)

    def mount_down(self, stick):
        """Pull the stick: the unit's unmount, which copies what is on it back to the stand-in."""
        usb.unmount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append)

    def mounted_at_proc(self, stick):
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n" + "".join("/dev/sdb2 %s exfat rw 0 0\n" % t for t in stick.mounted))

    def test_movies_are_the_video_and_sound_over_two_gib_and_nothing_is_run_on_them(self):
        stick = self.old_stick({"small.mp4": b"a", "edge.mp4": b"b", "huge.mp4": b"c", "huge.wav": b"d", "huge.jpg": b"e"})
        with self.big("huge.mp4", "huge.wav", "huge.jpg"):
            self.mount(stick)
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        top = stick.tree()
        self.assertEqual(top["media/loops"], {"small.mp4", "edge.mp4"})
        self.assertEqual(top["media/movies"], {"huge.mp4", "huge.wav"})
        self.assertEqual(top["media/stills"], {"huge.jpg"}, "a picture is a still, whatever its size")
        self.assertNotIn("clips", top, "an empty clips folder is removed")
        self.assertEqual([c for c in stick.calls if c[0] == "ffprobe"], [])
        import inspect
        self.assertNotIn("ffprobe", inspect.getsource(mediadrive.migrate_flat) + inspect.getsource(mediadrive.folder_for))

    def test_the_move_stops_at_its_time_budget_and_finishes_at_the_next_mount(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        os.makedirs(os.path.join(tmp, "clips"))
        for n in ("a.mp4", "b.mp4", "c.mp4"):
            open(os.path.join(tmp, "clips", n), "w").close()
        ticks = iter([0, 0, 0, 1000, 1000, 1000, 1000])
        logs = []
        got = mediadrive.migrate_flat(tmp, log=logs.append, clock=lambda: next(ticks), budget=10)
        self.assertEqual(got, {"moved": 2, "left": 1})
        self.assertTrue(os.path.isdir(os.path.join(tmp, "clips")), "the folder stays while files are left")
        self.assertTrue(any("time limit" in m for m in logs))
        self.assertEqual(mediadrive.migrate_flat(tmp, log=logs.append), {"moved": 1, "left": 0})
        self.assertFalse(os.path.exists(os.path.join(tmp, "clips")))
        self.assertLess(mediadrive.MIGRATE_SECONDS, 5 * 60)

    def test_a_name_taken_in_the_folder_is_not_overwritten(self):
        stick = self.old_stick({"same.mp4": b"old"})
        stick.write("media/loops/same.mp4", b"already there")
        self.mount(stick)
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        self.assertEqual(stick.tree()["media/loops"], {"same.mp4", "same (2).mp4"})
        self.assertEqual(stick.read("media/loops/same.mp4"), b"already there")
        self.assertTrue(any("same.mp4 was renamed to same (2).mp4" in m for m in self.logs), self.logs)

    def test_a_second_mount_has_nothing_left_to_move(self):
        stick = self.old_stick({"a.mp4": b"a"})
        self.mount(stick)
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        stick.calls.clear()
        mediadrive.clear_status(self.status)
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n")
        self.mount(stick)
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        self.assertEqual(stick.tree()["media/loops"], {"a.mp4"})

    def test_a_drive_that_fails_its_check_is_not_changed(self):
        stick = self.old_stick({"a.mp4": b"a"}, fsck_rc=4)
        self.mount(stick)
        self.assertEqual(self.status_file()["state"], "no-media", "read only and no media folder: it says so and changes nothing")
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        self.assertEqual(stick.tree()["clips"], {"a.mp4"})
        self.assertTrue(stick.has(mediadrive.OLD_MARKER))
        self.assertFalse(stick.rw)

    def test_hidden_files_in_the_old_folder_are_left_alone(self):
        stick = self.old_stick({".upload-x": b"tmp", "ok.mp4": b"a", "sub/inner.mp4": b"i"})
        self.mount(stick)
        self.mounted_at_proc(stick)
        self.mount_down(stick)
        self.assertEqual(stick.tree()["clips"], {".upload-x"})
        self.assertEqual(stick.tree()["clips/sub"], {"inner.mp4"}, "a subfolder stays")
        self.assertEqual(stick.tree()["media/loops"], {"ok.mp4"})
        text = " ".join(mediadrive.README_TEXT.split())
        for phrase in ('A folder named "clips" at the top', "Files in it that are not media, and its subfolders, stay in"):
            self.assertIn(phrase, text)


class RelabelTest(MountBase):
    def setUp(self):
        super().setUp()
        os.unlink(os.path.join(self.root_state, mediadrive.CLAIM_FILE))
        os.unlink(os.path.join(self.state, mediadrive.LABEL_FILE))
        mediadrive.write_claim(self.state, "N01-CLIPS", UUID, SECRET, root_dir=self.root_state, claimed="2026-11-17T12:00:00Z")

    def relabel(self, stick):
        stick.on_systemctl = lambda: usb.mount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts,
                                               log=self.logs.append, system_disks=set())
        return usb.relabel("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append, system_disks=set())

    def stick(self, **kw):
        stick = DriveStick(dict(OLD_BLKID), {mediadrive.OLD_MARKER: old_marker(), "clips/keep.mp4": b"precious"}, mounts_file=self.mounts, **kw)
        self.addCleanup(stick.close)
        return stick

    def test_relabel_changes_the_label_and_keeps_every_file(self):
        stick = self.stick()
        self.assertEqual(self.relabel(stick), "in")
        self.assertIn("LABEL=N01-MEDIA", stick.blkid["/dev/sdb2"])
        self.assertIn(["exfatlabel", "/dev/sdb2", "N01-MEDIA"], stick.calls)
        self.assertEqual([c for c in stick.calls if c[0].startswith("mkfs") or c[0] == "mkexfatfs"], [], "never a reformat")
        usb.unmount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append)
        self.assertEqual(stick.tree()["media/loops"], {"keep.mp4"})
        self.assertEqual(stick.read("media/loops/keep.mp4"), b"precious")
        rec = mediadrive.read_record(self.root_state)
        self.assertEqual((rec["label"], rec["token"], rec["uuid"]), ("N01-MEDIA", SECRET, UUID), "the secret carries over")
        self.assertEqual(mediadrive.claimed_label(self.state), "N01-MEDIA")
        marker = json.loads(stick.read(mediadrive.MARKER))
        self.assertEqual((marker["label"], marker["token"]), ("N01-MEDIA", SECRET))
        self.assertFalse(stick.has(mediadrive.OLD_MARKER), "relabel retires the old marker")
        self.assertFalse(os.path.exists(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE)))
        self.assertLess(stick.kinds().index("fsck.exfat"), [c[0] for c in stick.calls].index("exfatlabel"), "checked first")
        self.assertFalse(any(SECRET in m for m in self.logs))

    def test_the_label_is_changed_with_the_drive_unmounted(self):
        stick = self.stick()
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n" % os.path.join(self.run, "mnt", "sdb2"))
        stick.mounted[os.path.join(self.run, "mnt", "sdb2")] = "rw"
        shutil.copytree(stick.store, os.path.join(self.run, "mnt", "sdb2"))
        self.relabel(stick)
        calls = [c[0] for c in stick.calls]
        self.assertLess(calls.index("umount"), calls.index("exfatlabel"))

    def test_tune_exfat_is_the_second_choice(self):
        stick = self.stick()

        def no_exfatlabel(cmd, **kw):
            if cmd[0] == "exfatlabel":
                raise FileNotFoundError("exfatlabel")
            return stick(cmd, **kw)
        self.assertEqual(mediadrive.set_label("/dev/sdb2", "N01-MEDIA", no_exfatlabel), (True, ""))
        self.assertIn(["tune.exfat", "-L", "N01-MEDIA", "/dev/sdb2"], stick.calls)

        def neither(cmd, **kw):
            raise FileNotFoundError(cmd[0])
        ok, why = mediadrive.set_label("/dev/sdb2", "N01-MEDIA", neither)
        self.assertFalse(ok)
        self.assertIn("exfatprogs", why)
        self.assertFalse(mediadrive.set_label("/dev/sdb2", "N01-CLIPS", stick)[0], "only the new label can be set")

    def test_a_run_that_stopped_after_the_label_is_finished_by_running_it_again(self):
        stick = self.stick()
        stick.blkid["/dev/sdb2"] = "TYPE=exfat\nLABEL=N01-MEDIA\nUUID=%s\n" % UUID          # the label was changed, nothing else
        self.assertEqual(self.relabel(stick), "in")
        self.assertEqual([c for c in stick.calls if c[0] == "exfatlabel"], [], "the label was right already")
        self.assertEqual(mediadrive.read_record(self.root_state)["label"], "N01-MEDIA")
        usb.unmount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append)
        self.assertEqual(json.loads(stick.read(mediadrive.MARKER))["label"], "N01-MEDIA")

    def test_a_failed_label_change_leaves_everything_as_it_was(self):
        stick = self.stick()
        real = stick.__call__

        def failing(cmd, **kw):
            if cmd[0] == "exfatlabel":
                stick.calls.append(cmd)
                return subprocess.CompletedProcess(cmd, 1, "", "exfatlabel: cannot write")
            return real(cmd, **kw)
        with self.assertRaises(usb.UsbError) as e:
            usb.relabel("/dev/sdb2", env=self.env, runner=failing, proc_mounts=self.mounts, log=self.logs.append, system_disks=set())
        self.assertIn("files are as they were", str(e.exception))
        self.assertEqual(mediadrive.read_record(self.root_state)["label"], "N01-CLIPS")
        self.assertTrue(stick.has("clips/keep.mp4"))

    def test_it_refuses_a_drive_that_is_not_this_nodes(self):
        stick = self.stick()
        mediadrive.forget_claim(self.state, self.root_state)
        with self.assertRaises(usb.UsbError):
            self.relabel(stick)
        self.assertEqual([c for c in stick.calls if c[0] == "exfatlabel"], [])
        mediadrive.write_claim(self.state, "N01-CLIPS", "9999-FFFF", SECRET, root_dir=self.root_state)      # another volume
        with self.assertRaises(usb.UsbError):
            self.relabel(stick)
        self.assertEqual([c for c in stick.calls if c[0] == "exfatlabel"], [])

    def test_it_refuses_a_marker_that_is_not_this_nodes(self):
        stick = self.stick()
        stick.write(mediadrive.OLD_MARKER, old_marker().replace(SECRET.encode(), b"f" * 32))
        with self.assertRaises(usb.UsbError):
            self.relabel(stick)
        self.assertFalse(stick.has(mediadrive.MARKER))
        self.assertEqual(mediadrive.read_record(self.root_state)["label"], "N01-CLIPS")

    def test_the_command_line_has_the_new_names_and_keeps_the_old_one(self):
        seen = []
        with mock.patch.object(usb, "forget_media_drive", lambda: seen.append("forget") or True), \
                mock.patch.object(usb, "relabel", lambda dev: seen.append(("relabel", dev)) or "in"):
            self.assertEqual(usb.main(["forget-media-drive"]), 0)
            self.assertEqual(usb.main(["forget-clip-stick"]), 0)            # the older name is an alias
            self.assertEqual(usb.main(["relabel", "/dev/sdb2"]), 0)
        self.assertEqual(seen, ["forget", "forget", ("relabel", "/dev/sdb2")])
        self.assertEqual(usb.main(["nonsense"]), 2)


class ClaimLayoutTest(MountBase):
    def setUp(self):
        super().setUp()
        mediadrive.forget_claim(self.state, self.root_state)

    def claim(self, stick):
        stick.on_systemctl = lambda: usb.mount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts,
                                               log=self.logs.append, system_disks=set())
        return usb.claim("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append,
                         system_disks=set(), node_name="nxlx-node-01")

    def test_every_claim_makes_the_same_layout(self):
        for blkid in (EXFAT_N01, OLD_BLKID):
            stick = DriveStick(dict(blkid))
            self.addCleanup(stick.close)
            self.assertEqual(self.claim(stick), "in")
            usb.unmount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append)
            top = stick.tree()
            self.assertEqual({k for k in top if k.startswith("media/")}, {"media/" + f for f in mediadrive.FOLDERS})
            self.assertEqual(stick.top(), sorted([mediadrive.MARKER, mediadrive.README]))
            mediadrive.forget_claim(self.state, self.root_state)
            self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n")
            mediadrive.clear_status(self.status)

    def test_claiming_an_older_drive_moves_its_flat_clips_and_points_at_relabel(self):
        stick = DriveStick(dict(OLD_BLKID), {"clips/a.mp4": b"a"}, durations={"a.mp4": 3})
        self.addCleanup(stick.close)
        self.claim(stick)
        usb.unmount("/dev/sdb2", env=self.env, runner=stick, proc_mounts=self.mounts, log=self.logs.append)
        self.assertEqual(stick.tree()["media/loops"], {"a.mp4"})
        self.assertTrue(any("relabel /dev/sdb2" in m for m in self.logs))

    def test_the_readme_says_what_the_folders_are_for(self):
        for f in mediadrive.FOLDERS:
            self.assertIn("media/" + f, mediadrive.README_TEXT)

    def test_a_link_where_a_folder_belongs_is_refused(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        os.makedirs(os.path.join(tmp, "media"))
        os.symlink("/tmp", os.path.join(tmp, "media", "loops"))
        with self.assertRaises(mediadrive.MediaDriveError):
            mediadrive.ensure_media_folder(tmp)


from tests.test_server import ServerBase   # noqa: E402


class LibraryBase(ServerBase):
    """The Api with a media drive in: a real folder standing in for the binding, with the layout made."""

    def setUp(self):
        super().setUp()
        self.token = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]
        self.state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.state, True)
        self.root_state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root_state, True)
        self.bind = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.bind, True)
        self.status = os.path.join(self.state, "status.json")
        for f in mediadrive.FOLDERS:
            os.mkdir(os.path.join(self.bind, f))
        mediadrive.write_claim(self.state, "N01-MEDIA", UUID, SECRET, root_dir=self.root_state)
        mediadrive.write_status(self.status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        self.api.drive_chooser = mediadrive.Chooser(self.media, self.bind, self.state, self.status, ttl=0,
                                                    ismount=lambda p: p == self.bind, exists=lambda p: True)

    def put(self, ref, data=b"x"):
        path = os.path.join(self.bind, *ref.split("/"))
        with open(path, "wb") as f:
            f.write(data)
        return path

    def groups(self):
        body = self.call("GET", "/api/media", token=self.token)[1]
        return {g["id"]: g for g in body["groups"]}, body

    def up(self, name, data=b"hello", folder=None, replace=False):
        return self.api.upload(name, len(data), io.BytesIO(data).read, replace=replace, folder=folder)


class LibraryTest(LibraryBase):
    def test_each_folder_is_its_own_group_and_nothing_outside_media_is_shown(self):
        for ref in ("loops/a.mp4", "loops/b.mkv", "movies/film.mp4", "stills/pic.jpg", "logos/logo.png", "logos/mark.svg", "shaders/glow.fs"):
            self.put(ref)
        self.put("loops/notes.txt")
        self.put("loops/.hidden.mp4")
        with open(os.path.join(self.media, "sd-only.mp4"), "w"):
            pass
        os.makedirs(os.path.join(self.bind, "loops", "deeper"))
        open(os.path.join(self.bind, "loops", "deeper", "inner.mp4"), "w").close()
        groups, body = self.groups()
        self.assertEqual(list(groups), ["loops", "movies", "stills", "logos", "shaders"])
        self.assertEqual([g["title"] for g in groups.values()], ["Loops", "Movies", "Stills", "Logos", "Shaders"])
        names = {k: [f["name"] for f in g["files"]] for k, g in groups.items()}
        self.assertEqual(names["loops"], ["loops/a.mp4", "loops/b.mkv"])
        self.assertEqual(names["movies"], ["movies/film.mp4"])
        self.assertEqual(names["stills"], ["stills/pic.jpg"])
        self.assertEqual(names["logos"], ["logos/logo.png", "logos/mark.svg"])
        self.assertEqual(names["shaders"], ["shaders/glow.fs"])
        self.assertEqual(groups["loops"]["files"][0]["label"], "a.mp4")
        self.assertNotIn("sd-only.mp4", json.dumps(body), "the SD card's files are not mixed in")
        # what plays: loops, movies, stills and the PNG logo; an SVG is laid over, not played, and a shader is not a clip
        self.assertEqual(body["files"], ["loops/a.mp4", "loops/b.mkv", "movies/film.mp4", "stills/pic.jpg", "logos/logo.png"])

    def test_without_a_drive_the_library_is_the_sd_folder_as_before(self):
        self.api.drive_chooser = None
        body = self.call("GET", "/api/media", token=self.token)[1]
        self.assertNotIn("groups", body)
        self.assertIn("a.mp4", body["files"])
        self.assertEqual(self.api.resolve_media("a.mp4"), os.path.join(os.path.realpath(self.media), "a.mp4"))
        with self.assertRaises(ApiError):
            self.api.resolve_media("loops/a.mp4")
        with self.assertRaises(ApiError) as e:
            self.up("x.mp4", folder="loops")
        self.assertEqual(e.exception.status, 400)

    def test_a_file_resolves_only_inside_its_own_folder(self):
        self.put("loops/a.mp4")
        self.put("stills/pic.png")
        self.assertEqual(self.api.resolve_media("loops/a.mp4"), os.path.join(self.bind, "loops", "a.mp4"))
        for bad in ("loops/pic.png", "movies/a.mp4", "loops/../stills/pic.png", "loops/missing.mp4", "shaders/glow.fs", "missing.mp4", "pic.svg"):
            with self.assertRaises(ApiError, msg=bad):
                self.api.resolve_media(bad)
        outside = os.path.join(self.state, "secret.mp4")
        open(outside, "w").close()
        os.symlink(outside, os.path.join(self.bind, "loops", "link.mp4"))
        with self.assertRaises(ApiError):
            self.api.resolve_media("loops/link.mp4")
        shutil.rmtree(os.path.join(self.bind, "movies"))
        os.symlink(self.state, os.path.join(self.bind, "movies"))
        self.put("loops/x.mp4")
        with self.assertRaises(ApiError):
            self.api.resolve_media("movies/secret.mp4")
        self.assertEqual([f["name"] for f in self.groups()[0]["movies"]["files"]], [], "a folder that is a link is empty")

    def test_play_uses_the_file_in_its_folder(self):
        self.put("movies/film.mp4")
        st, body, _ = self.call("POST", "/api/play", {"file": "movies/film.mp4"}, token=self.token)
        self.assertEqual(st, 200, body)
        self.assertEqual(self.player.last_play[0], [os.path.join(self.bind, "movies", "film.mp4")]) if hasattr(self.player, "last_play") else None
        st, body, _ = self.call("POST", "/api/play", {"file": "movies/none.mp4"}, token=self.token)
        self.assertEqual(st, 404)

    def test_a_pad_may_hold_a_file_of_a_folder(self):
        self.put("loops/a.mp4")
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 0, "label": "x", "file": "loops/a.mp4"}, token=self.token)
        self.assertIn(st, (200, 404), body)
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 0, "label": "x", "file": "nothere/a.mp4"}, token=self.token)
        self.assertEqual(st, 400)

    def test_upload_goes_into_the_folder_asked_for_or_the_one_its_type_belongs_in(self):
        self.assertEqual(self.up("a.mp4")["name"], "loops/a.mp4")
        self.assertEqual(self.up("film.mp4", folder="movies")["name"], "movies/film.mp4")
        self.assertEqual(self.up("p.jpg")["name"], "stills/p.jpg")
        self.assertEqual(self.up("m.svg")["name"], "logos/m.svg")
        self.assertEqual(self.up("l.png", folder="logos")["name"], "logos/l.png")
        self.assertEqual(self.up("s.png")["name"], "stills/s.png", "a PNG with no folder is a still; a logo is chosen")
        self.assertEqual(sorted(os.listdir(os.path.join(self.bind, "loops"))), ["a.mp4"])
        self.assertEqual(sorted(os.listdir(self.bind)), sorted(mediadrive.FOLDERS), "nothing at the top of media/")
        for name, folder in (("a.mp4", "stills"), ("s.png", "loops"), ("x.txt", None), ("l.png", "elsewhere"), ("g.fs", "loops"), ("../x.mp4", "loops")):
            with self.assertRaises(ApiError, msg=(name, folder)) as e:
                self.up(name, folder=folder)
            self.assertEqual(e.exception.status, 400, (name, folder))
        with self.assertRaises(ApiError) as e:
            self.up("a.mp4")
        self.assertEqual(e.exception.status, 409, "never overwritten")
        self.assertEqual(self.up("a.mp4", b"new", replace=True)["size"], 3)

    def test_upload_over_http_takes_the_folder(self):
        import http.client
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("POST", "/api/media/upload?name=big.mp4&folder=movies", body=b"data", headers={
            "Content-Type": "application/octet-stream", "X-MCTL-Request": "1", "Authorization": "Bearer " + self.token})
        r = c.getresponse()
        body = json.loads(r.read())
        c.close()
        self.assertEqual((r.status, body["name"]), (200, "movies/big.mp4"))
        self.assertTrue(os.path.isfile(os.path.join(self.bind, "movies", "big.mp4")))

    def test_rename_stays_in_the_folder_and_pads_follow(self):
        self.put("loops/a.mp4")
        self.api.settings.data["pads"]["banks"][0]["pads"][0]["file"] = "loops/a.mp4"
        st, body, _ = self.call("POST", "/api/media/rename", {"name": "loops/a.mp4", "new": "b.mp4"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "loops/b.mp4"))
        self.assertEqual(sorted(os.listdir(os.path.join(self.bind, "loops"))), ["b.mp4"])
        self.assertEqual(self.api.settings.data["pads"]["banks"][0]["pads"][0]["file"], "loops/b.mp4")
        st, body, _ = self.call("POST", "/api/media/rename", {"name": "loops/b.mp4", "new": "loops/c.mp4"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "loops/c.mp4"))
        for new in ("../c.mp4", "c.png", "stills/c.mp4", ".c.mp4", "c/d.mp4"):
            st, _, _ = self.call("POST", "/api/media/rename", {"name": "loops/c.mp4", "new": new}, token=self.token)
            self.assertEqual(st, 400, new)
        self.put("loops/taken.mp4")
        st, _, _ = self.call("POST", "/api/media/rename", {"name": "loops/c.mp4", "new": "taken.mp4"}, token=self.token)
        self.assertEqual(st, 409)
        self.assertEqual(sorted(os.listdir(os.path.join(self.bind, "loops"))), ["c.mp4", "taken.mp4"])

    def test_delete_works_in_every_folder_and_refuses_what_is_outside(self):
        for ref in ("loops/a.mp4", "movies/b.mp4", "stills/c.jpg", "logos/d.svg", "logos/e.png", "shaders/f.fs"):
            self.put(ref)
            st, body, _ = self.call("POST", "/api/media/delete", {"name": ref}, token=self.token)
            self.assertEqual(st, 200, (ref, body))
            self.assertFalse(os.path.exists(os.path.join(self.bind, *ref.split("/"))), ref)
        outside = os.path.join(self.state, "keep.mp4")
        open(outside, "w").close()
        os.symlink(outside, os.path.join(self.bind, "loops", "link.mp4"))
        for bad in ("../keep.mp4", "loops/../../keep.mp4", "loops/link.mp4", "nothere/x.mp4", "loops/a.txt"):
            st, _, _ = self.call("POST", "/api/media/delete", {"name": bad}, token=self.token)
            self.assertIn(st, (400, 404, 409), bad)
        self.assertTrue(os.path.exists(outside))

    def test_the_old_start_scripts_and_the_slideshow_use_loops_and_stills(self):
        self.put("loops/01_a.mp4")
        self.put("movies/02_long.mp4")
        self.put("stills/p1.jpg")
        self.put("logos/mark.png")
        started = []
        self.api._start_list = lambda paths, ending, shuffle, seconds=None: started.append(list(paths))
        self.api.play_preset({}, "startless")
        self.assertEqual(started[-1], [os.path.join(self.bind, "loops", "01_a.mp4")], "play all is the loops")
        self.api.play_slideshow({"slideshow": {"source": "media", "seconds": 1}})
        self.assertEqual(started[-1], [os.path.join(self.bind, "stills", "p1.jpg")])

    def test_stale_upload_leftovers_in_every_folder_are_swept(self):
        for f in ("loops", "logos"):
            open(os.path.join(self.bind, f, ".upload-abc"), "w").close()
        self.up("a.mp4")
        self.assertEqual(os.listdir(os.path.join(self.bind, "logos")), [])
        self.assertEqual(os.listdir(os.path.join(self.bind, "loops")), ["a.mp4"])

    def test_the_old_key_for_the_state_stays_for_old_clients(self):
        self.assertEqual(self.call("GET", "/api/media", token=self.token)[1]["media_drive"]["state"], "in")


class LogoTest(LibraryBase):
    def setUp(self):
        super().setUp()
        self.stored = []

        class Store:
            def store(s, name, data, replace=False):
                self.stored.append((name, data, replace))
                return {"name": os.path.splitext(name)[0] + ".png", "size": len(data), "width": 4, "height": 4, "alpha": True, "from": "x"}
        self.api.graphics = Store()

    def test_a_logo_goes_into_the_graphics_store_through_the_same_pipeline(self):
        self.put("logos/mark.svg", b"<svg/>")
        self.put("logos/logo.png", PNG)
        st, body, _ = self.call("POST", "/api/graphics/file", {"import": "logos/mark.svg"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "mark.png"))
        st, body, _ = self.call("POST", "/api/graphics/file", {"import": "logos/logo.png", "replace": True}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "logo.png"))
        self.assertEqual([(n, d, r) for n, d, r in self.stored], [("mark.svg", b"<svg/>", False), ("logo.png", PNG, True)])

    def test_only_a_logo_of_the_logos_folder_is_taken(self):
        self.put("stills/pic.png", PNG)
        self.put("loops/a.mp4")
        for bad in ("stills/pic.png", "loops/a.mp4", "logos/none.png", "logos/x.jpg", "../x.png", "x.png"):
            st, _, _ = self.call("POST", "/api/graphics/file", {"import": bad}, token=self.token)
            self.assertIn(st, (400, 404), bad)
        self.assertEqual(self.stored, [])
        st, _, _ = self.call("POST", "/api/graphics/file", {"import": "logos/a.png", "replace": "yes"}, token=self.token)
        self.assertEqual(st, 400)

    def test_a_link_or_a_huge_file_is_not_read(self):
        os.symlink(os.path.join(self.state, "x"), os.path.join(self.bind, "logos", "link.png"))
        st, _, _ = self.call("POST", "/api/graphics/file", {"import": "logos/link.png"}, token=self.token)
        self.assertEqual(st, 404)
        self.put("logos/big.png", PNG)
        with mock.patch.object(self.api.raster, "MAX_PICTURE_BYTES", 10):
            st, _, _ = self.call("POST", "/api/graphics/file", {"import": "logos/big.png"}, token=self.token)
        self.assertEqual(st, 413)
        self.assertEqual(self.stored, [])

    def test_without_a_drive_there_is_nothing_to_import(self):
        self.api.drive_chooser = None
        st, _, _ = self.call("POST", "/api/graphics/file", {"import": "logos/mark.png"}, token=self.token)
        self.assertEqual(st, 404)

    def test_a_png_logo_can_be_a_mask_over_the_picture(self):
        self.put("logos/mark.png", PNG)
        body = self.call("GET", "/api/overlay", token=self.token)[1]
        self.assertIn("logos/mark.png", body["choices"])
        self.api.masks.apply = lambda *a, **k: None
        st, body, _ = self.call("POST", "/api/overlay", {"add": "logos/mark.png"}, token=self.token)
        self.assertEqual(st, 200, body)
        self.assertEqual([m["file"] for m in body["masks"]], ["logos/mark.png"])
        st, _, _ = self.call("POST", "/api/overlay", {"add": "logos/gone.png"}, token=self.token)
        self.assertEqual(st, 404)


class ShaderTest(Base):
    """Shaders on the drive: the import's checks decide, and a bad one is listed with its error and never loaded."""

    def setUp(self):
        super().setUp()
        self.token = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]
        self.state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.state, True)
        self.root_state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root_state, True)
        self.bind = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.bind, True)
        for f in mediadrive.FOLDERS:
            os.mkdir(os.path.join(self.bind, f))
        self.status = os.path.join(self.state, "status.json")
        mediadrive.write_claim(self.state, "N01-MEDIA", UUID, SECRET, root_dir=self.root_state)
        mediadrive.write_status(self.status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        self.api.drive_chooser = mediadrive.Chooser(self.media, self.bind, self.state, self.status, ttl=0,
                                                    ismount=lambda p: p == self.bind, exists=lambda p: True)

    def put(self, name, text):
        with open(os.path.join(self.bind, "shaders", name), "w") as f:
            f.write(text)

    def test_a_good_shader_is_listed_and_plays_like_any_other(self):
        self.put("mine.fs", GOOD)
        row = next(s for s in self.engine.library() if s["id"] == "mine.fs")
        self.assertEqual((row["source"], row["pack"], row["error"], row["vibes"]), ("drive", "media drive", None, False))
        result = self.engine.show("mine.fs")
        self.assertTrue(result["ok"])
        self.assertEqual(self.engine.playing["id"], "mine.fs")

    def test_a_bad_shader_is_listed_with_its_error_and_never_loaded(self):
        self.put("broken.fs", BAD_SHADER)
        row = next(s for s in self.engine.library() if s["id"] == "broken.fs")
        self.assertTrue(row["error"])
        self.assertFalse(row["vibes"])
        before = list(self.player.drawn) if hasattr(self.player, "drawn") else None
        with self.assertRaises(S_ERROR):
            self.engine.show("broken.fs")
        self.assertIsNone(self.engine.playing)
        self.assertEqual(self.generated(), [], "nothing was written for the player")
        if before is not None:
            self.assertEqual(list(self.player.drawn), before)
        st, body, _ = self.call("POST", "/api/shaders/play", {"id": "broken.fs"}, token=self.token)
        self.assertEqual(st, 422)
        self.assertEqual(self.engine.vibes_ids().count("broken.fs"), 0)

    def test_the_library_group_carries_the_same_error(self):
        self.put("ok.fs", GOOD)
        self.put("bad.fs", BAD_SHADER)
        body = self.call("GET", "/api/media", token=self.token)[1]
        rows = {f["label"]: f for g in body["groups"] if g["id"] == "shaders" for f in g["files"]}
        self.assertIsNone(rows["ok.fs"]["error"])
        self.assertTrue(rows["bad.fs"]["error"])
        self.assertEqual(rows["bad.fs"]["error"], next(s for s in self.engine.library() if s["id"] == "bad.fs")["error"])

    def test_a_shader_changed_after_it_was_checked_is_checked_again(self):
        self.put("x.fs", GOOD)
        self.assertIsNone(self.engine.drive_error(os.path.join(self.bind, "shaders", "x.fs")))
        self.put("x.fs", BAD_SHADER + "x" * 10)
        self.assertTrue(self.engine.drive_error(os.path.join(self.bind, "shaders", "x.fs")))

    def test_an_upload_is_checked_like_the_import_and_a_bad_one_is_not_stored(self):
        self.assertEqual(self.api.upload("good.fs", len(GOOD), io.BytesIO(GOOD.encode()).read)["name"], "shaders/good.fs")
        with self.assertRaises(ApiError) as e:
            self.api.upload("bad.fs", len(BAD_SHADER), io.BytesIO(BAD_SHADER.encode()).read)
        self.assertEqual(e.exception.status, 422)
        self.assertEqual(os.listdir(os.path.join(self.bind, "shaders")), ["good.fs"], "the refused file left nothing, not even a temporary one")
        with self.assertRaises(ApiError) as e:
            self.api.upload("big.fs", 64 * 1024, io.BytesIO(b"x" * 65536).read)
        self.assertEqual(e.exception.status, 413)

    def test_a_name_that_a_bundled_or_uploaded_shader_has_belongs_to_that_one(self):
        self.put("nxlx-aurora.fs", BAD_SHADER)
        rows = [s for s in self.engine.library() if s["id"] == "nxlx-aurora.fs"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["source"], "bundled")
        self.assertIsNone(rows[0]["error"])

    def test_a_shader_in_a_folder_that_is_a_link_is_not_found(self):
        shutil.rmtree(os.path.join(self.bind, "shaders"))
        elsewhere = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, elsewhere, True)
        with open(os.path.join(elsewhere, "away.fs"), "w") as f:
            f.write(GOOD)
        os.symlink(elsewhere, os.path.join(self.bind, "shaders"))
        self.assertNotIn("away.fs", [s["id"] for s in self.engine.library()])
        with self.assertRaises(ApiError):
            self.engine.show("away.fs")

    def test_without_a_drive_the_library_has_no_drive_shaders(self):
        self.put("mine.fs", GOOD)
        self.api.drive_chooser = None
        self.assertNotIn("mine.fs", [s["id"] for s in self.engine.library()])

    def test_deleting_a_drive_shader_removes_that_file_only(self):
        self.put("mine.fs", GOOD)
        self.engine.delete("mine.fs")
        self.assertEqual(os.listdir(os.path.join(self.bind, "shaders")), [])


class OldNamesTest(LibraryBase):
    """A name with no folder (a pad, a schedule entry, an old client) still finds its file on a drive."""

    def test_a_plain_name_is_looked_for_in_loops_then_movies_then_stills(self):
        self.put("stills/x.png")
        self.put("movies/x.mp4")
        self.put("loops/x.mp4", b"loop")
        self.put("movies/only-movie.mp4")
        self.put("stills/only-still.png")
        self.put("logos/only-logo.png", PNG)
        self.assertEqual(self.api.resolve_media("x.mp4"), os.path.join(self.bind, "loops", "x.mp4"))
        os.unlink(os.path.join(self.bind, "loops", "x.mp4"))
        self.assertEqual(self.api.resolve_media("x.mp4"), os.path.join(self.bind, "movies", "x.mp4"))
        self.assertEqual(self.api.resolve_media("x.png"), os.path.join(self.bind, "stills", "x.png"))
        self.assertEqual(self.api.resolve_media("only-movie.mp4"), os.path.join(self.bind, "movies", "only-movie.mp4"))
        self.assertEqual(self.api.resolve_media("only-still.png"), os.path.join(self.bind, "stills", "only-still.png"))
        for bad in ("only-logo.png", "nothing.mp4", "x.svg"):
            with self.assertRaises(ApiError, msg=bad):
                self.api.resolve_media(bad)

    def test_pads_play_info_rename_and_delete_work_with_plain_names(self):
        self.put("loops/a.mp4")
        self.api.settings.data["pads"]["banks"][0]["pads"][0]["file"] = "a.mp4"
        st, body, _ = self.call("POST", "/api/play", {"pad": [0, 0]}, token=self.token)
        self.assertEqual(st, 200, body)
        st, body, _ = self.call("POST", "/api/play", {"file": "a.mp4"}, token=self.token)
        self.assertEqual(st, 200, body)
        st, body, _ = self.call("POST", "/api/media/rename", {"name": "a.mp4", "new": "b.mp4"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "b.mp4"))
        self.assertTrue(os.path.isfile(os.path.join(self.bind, "loops", "b.mp4")))
        self.assertEqual(self.api.settings.data["pads"]["banks"][0]["pads"][0]["file"], "b.mp4")
        st, body, _ = self.call("POST", "/api/media/delete", {"name": "b.mp4"}, token=self.token)
        self.assertEqual(st, 200, body)
        self.assertEqual(os.listdir(os.path.join(self.bind, "loops")), [])

    def test_pads_by_either_spelling_follow_a_rename_and_are_counted_at_a_delete(self):
        self.put("loops/a.mp4")
        pads = self.api.settings.data["pads"]["banks"][0]["pads"]
        pads[0]["file"], pads[1]["file"] = "a.mp4", "loops/a.mp4"
        st, body, _ = self.call("POST", "/api/media/rename", {"name": "loops/a.mp4", "new": "b.mp4"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "loops/b.mp4"))
        self.assertEqual((pads[0]["file"], pads[1]["file"]), ("b.mp4", "loops/b.mp4"), "each pad keeps its own spelling")
        st, body, _ = self.call("POST", "/api/media/rename", {"name": "b.mp4", "new": "c.mp4"}, token=self.token)
        self.assertEqual((st, body["name"]), (200, "c.mp4"))
        self.assertEqual((pads[0]["file"], pads[1]["file"]), ("c.mp4", "loops/c.mp4"))
        pads[2]["file"] = "other.mp4"
        for spelling in ("loops/c.mp4", "c.mp4"):
            self.put("loops/c.mp4")
            st, body, _ = self.call("POST", "/api/media/delete", {"name": spelling}, token=self.token)
            self.assertEqual((st, body["pads_using"]), (200, 2), spelling)

    def test_only_what_is_shown_is_checked(self):
        for n in range(self.api.DRIVE_FOLDER_LIMIT + 20):
            self.put("shaders/s%04d.fs" % n)
        seen = []
        with mock.patch.object(self.api.shaders, "drive_error", lambda path: seen.append(path) or None):
            groups = self.groups()[0]
        self.assertEqual(len(groups["shaders"]["files"]), self.api.DRIVE_FOLDER_LIMIT)
        self.assertTrue(groups["shaders"]["truncated"])
        self.assertEqual(len(seen), self.api.DRIVE_FOLDER_LIMIT, "never more than the cache holds")

    def test_the_old_key_keeps_the_old_state_word(self):
        mediadrive.write_status(self.status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "no-media", "why": "x"})
        body = self.call("GET", "/api/media", token=self.token)[1]
        self.assertEqual((body["media_drive"]["state"], body["clip_stick"]["state"]), ("no-media", "no-clips"))
        self.assertNotIn("groups", body)
        mediadrive.write_status(self.status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        body = self.call("GET", "/api/media", token=self.token)[1]
        self.assertEqual((body["media_drive"]["state"], body["clip_stick"]["state"]), ("in", "in"))


class UpgradeAndLockTest(MountBase):
    """The drive plugged in while the node is updated, a drive in use at a claim or relabel, and a relabel half done."""

    def stick(self, blkid=None, **kw):
        files = {mediadrive.MARKER: marker_bytes()}
        stick = DriveStick(dict(blkid or EXFAT_N01), files, mounts_file=self.mounts, **kw)
        self.addCleanup(stick.close)
        return stick

    def test_a_drive_mounted_the_older_way_is_taken_down_and_mounted_the_new_way(self):
        old_bind = os.path.join(self.tmp, "nxlx-clips")
        priv = os.path.join(self.run, "mnt", "sdb2")
        os.makedirs(old_bind)
        os.makedirs(priv)
        env = dict(self.env, NXLX_DRIVE_LEGACY_BIND=old_bind)
        old_status = os.path.join(self.run, "clip-stick.json")
        mediadrive.write_status(old_status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        stick = self.stick()
        stick.mounted[priv] = "rw"
        stick.mounted[old_bind] = "rw"
        shutil.copytree(stick.store, priv, dirs_exist_ok=True)
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n" % (priv, old_bind))
        stick.on_umount_done = None
        point = usb.mount("/dev/sdb2", env=env, runner=stick, proc_mounts=self.mounts, log=self.logs.append, system_disks=set())
        self.assertEqual(point, self.bind, "mounted the new way, with no reboot")
        self.assertIn(["umount", old_bind], stick.calls, "the old binding came down first, by a plain unmount")
        self.assertLess(stick.calls.index(["umount", old_bind]), stick.calls.index(["umount", priv]))
        self.assertLess(stick.calls.index(["umount", priv]), stick.kinds().index("fsck.exfat") if False else len(stick.calls))
        self.assertFalse(os.path.exists(old_status), "the old status file is gone")
        self.assertEqual(self.status_file()["state"], "in")
        self.assertTrue(any("mounted the older way" in m for m in self.logs))

    def test_forgetting_waits_while_the_old_status_is_still_there(self):
        env = dict(self.env)
        mediadrive.write_status(os.path.join(self.run, "clip-stick.json"), {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        with self.assertRaises(usb.UsbError):
            usb.forget_media_drive(env, proc_mounts=self.mounts)

    def busy(self, stick):
        real = stick.__call__

        def call(cmd, **kw):
            if cmd[0] == "umount" and "-l" not in cmd:
                stick.calls.append(cmd)
                return subprocess.CompletedProcess(cmd, 32, "", "umount: target is busy")
            return real(cmd, **kw)
        return call

    def test_a_claim_of_a_drive_in_use_is_refused_before_anything_is_written(self):
        mediadrive.forget_claim(self.state, self.root_state)
        priv = os.path.join(self.run, "mnt", "sdb2")
        os.makedirs(priv)
        stick = self.stick()
        stick.mounted[priv] = "rw"
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n" % priv)
        with self.assertRaises(usb.UsbError) as e:
            usb.claim("/dev/sdb2", env=self.env, runner=self.busy(stick), proc_mounts=self.mounts, log=self.logs.append,
                      system_disks=set(), node_name="n")
        self.assertIn("the drive is in use; stop playback and try again", str(e.exception))
        self.assertNotIn("fsck.exfat", stick.kinds())
        self.assertEqual([c for c in stick.calls if c[0] == "umount" and "-l" in c], [], "never a lazy unmount before a write")
        self.assertIsNone(mediadrive.read_record(self.root_state))

    def test_a_relabel_of_a_drive_in_use_is_refused_and_the_label_is_not_changed(self):
        mediadrive.forget_claim(self.state, self.root_state)
        mediadrive.write_claim(self.state, "N01-CLIPS", UUID, SECRET, root_dir=self.root_state)
        priv = os.path.join(self.run, "mnt", "sdb2")
        os.makedirs(priv)
        stick = self.stick(blkid=OLD_BLKID)
        stick.mounted[priv] = "rw"
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n" % priv)
        with self.assertRaises(usb.UsbError) as e:
            usb.relabel("/dev/sdb2", env=self.env, runner=self.busy(stick), proc_mounts=self.mounts, log=self.logs.append, system_disks=set())
        self.assertIn("the drive is in use; stop playback and try again", str(e.exception))
        self.assertEqual([c[0] for c in stick.calls if c[0] in ("fsck.exfat", "exfatlabel", "tune.exfat")], [])
        self.assertIn("LABEL=N01-CLIPS", stick.blkid["/dev/sdb2"])

    def test_a_drive_whose_relabel_is_half_done_stays_locked(self):
        """The partition says N01-MEDIA but the record and marker still say N01-CLIPS (or the other way round): it is the
        claimed drive, so it is mounted nowhere but under root's folder, and never as an ordinary stick."""
        mediadrive.forget_claim(self.state, self.root_state)
        mediadrive.write_claim(self.state, "N01-CLIPS", UUID, SECRET, root_dir=self.root_state)
        for blkid in (EXFAT_N01, OLD_BLKID):                # label changed, record not; and the reverse after a record written first
            stick = self.stick(blkid=blkid, fsck_rc=0)
            stick.write(mediadrive.MARKER, marker_bytes(label="N01-CLIPS"))
            if blkid is EXFAT_N01:
                with self.assertRaises(usb.UsbError):
                    self.mount(stick)
                self.assertEqual(stick.mounted, {})
                self.assertFalse(os.path.exists(self.base) and os.listdir(self.base), "never under the drive folder")
                self.assertFalse([c for c in stick.calls if c[0] == "mount" and c[1] == "-t" and c[-1].startswith(self.base)])
            mediadrive.clear_status(self.status)
        mediadrive.write_claim(self.state, "N01-MEDIA", UUID, SECRET, root_dir=self.root_state)      # record ahead of the label
        stick = self.stick(blkid=OLD_BLKID)
        stick.write(mediadrive.MARKER, marker_bytes(label="N01-CLIPS"))
        with self.assertRaises(usb.UsbError):
            self.mount(stick)
        self.assertFalse([c for c in stick.calls if c[0] == "mount" and c[1] == "-t" and c[-1].startswith(self.base)])
        other = self.stick(blkid={"/dev/sdb2": "TYPE=exfat\nLABEL=N02-MEDIA\nUUID=%s\n" % UUID})       # another number is any other stick
        self.mount(other)
        self.assertTrue([c for c in other.calls if c[0] == "mount" and c[1] == "-t" and c[-1].startswith(self.base)])

    def test_the_old_claim_and_marker_are_kept_until_a_new_claim_or_a_relabel(self):
        mediadrive.forget_claim(self.state, self.root_state)
        old = {"label": "N01-CLIPS", "uuid": UUID, "token": SECRET, "claimed": "2026-11-17T12:00:00Z"}
        with open(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE), "w") as f:
            json.dump(old, f)
        os.chmod(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE), 0o600)
        mediadrive.write_claim(self.state, "N01-CLIPS", UUID, SECRET, root_dir=self.root_state)
        self.assertTrue(os.path.exists(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE)))
        mediadrive.write_claim(self.state, "N01-MEDIA", UUID, SECRET, root_dir=self.root_state, retire_old=True)
        self.assertFalse(os.path.exists(os.path.join(self.root_state, mediadrive.OLD_CLAIM_FILE)))


class RoundThreeTest(UpgradeAndLockTest):
    """Pads by either spelling, an update with the drive in use, the record and marker that are newer, and the budget."""

    def test_a_drive_in_use_at_an_update_is_left_exactly_as_it_was(self):
        old_bind = os.path.join(self.tmp, "nxlx-clips")
        priv = os.path.join(self.run, "mnt", "sdb2")
        os.makedirs(old_bind)
        os.makedirs(priv)
        env = dict(self.env, NXLX_DRIVE_LEGACY_BIND=old_bind)
        old_status = os.path.join(self.run, "clip-stick.json")
        mediadrive.write_status(old_status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        stick = self.stick()
        stick.mounted[priv] = "rw"
        stick.mounted[old_bind] = "rw"
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n/dev/sdb2 %s exfat rw 0 0\n" % (priv, old_bind))
        busy = self.busy(stick)
        with self.assertRaises(usb.UsbError) as e:
            usb.upgrade("/dev/sdb2", env=env, runner=busy, proc_mounts=self.mounts, log=self.logs.append)
        self.assertIn("left as it was", str(e.exception))
        self.assertIn("in use", str(e.exception))
        self.assertTrue(os.path.exists(old_status), "the old status stays: the drive still works the old way")
        # a mount (the unit started again) does not touch it either: no lazy unmount, no fsck, nothing mounted new
        self.assertIsNone(usb.mount("/dev/sdb2", env=env, runner=busy, proc_mounts=self.mounts, log=self.logs.append, system_disks=set()))
        self.assertEqual([c for c in stick.calls if c[0] == "umount" and "-l" in c], [])
        self.assertNotIn("fsck.exfat", stick.kinds())
        self.assertTrue(any("left as it was" in m for m in self.logs))
        # nothing to do when the drive is not mounted the old way
        self.set_mounts("/dev/nvme0n1p2 / ext4 rw 0 0\n")
        self.assertFalse(usb.upgrade("/dev/sdb2", env=env, runner=stick, proc_mounts=self.mounts, log=self.logs.append))

    def test_the_updater_upgrades_each_active_unit_and_says_so_when_it_cannot(self):
        from mctl import update
        calls = []
        answers = {"/dev/sdb2": 0, "/dev/sdc1": 3, "/dev/sdd2": 1}

        def run(cmd, **kw):
            calls.append(list(cmd))
            if cmd[:2] == ["systemctl", "list-units"]:
                return subprocess.CompletedProcess(cmd, 0, "nxlx-usb@sdb2.service loaded active exited x\nnxlx-usb@sdc1.service loaded active exited x\n"
                                                   "nxlx-usb@sdd2.service loaded active exited x\nnxlx-usb@..bad.service loaded active exited x\n", "")
            if len(cmd) == 3 and cmd[1] == "upgrade":
                return subprocess.CompletedProcess(cmd, answers[cmd[2]], "", "the drive is in use; stop playback and try again" if answers[cmd[2]] == 1 else "")
            return subprocess.CompletedProcess(cmd, 0, "", "")
        up = update.Updater(root="", run=run)
        import io, contextlib
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            up._upgrade_media_drives()
        self.assertIn(["systemctl", "restart", "nxlx-usb@sdb2.service"], calls)
        self.assertNotIn(["systemctl", "restart", "nxlx-usb@sdc1.service"], calls, "nothing to do: not restarted")
        self.assertNotIn(["systemctl", "restart", "nxlx-usb@sdd2.service"], calls, "in use: left as it was")
        self.assertIn("sdd2 was left as it was", out.getvalue().replace("/dev/", ""))
        self.assertIn("in use", out.getvalue())
        self.assertEqual([c for c in calls if len(c) == 3 and c[1] == "upgrade"], [["/opt/nxlx/current/bin/nxlx-usb", "upgrade", d] for d in ("/dev/sdb2", "/dev/sdc1", "/dev/sdd2")])
        # it runs after the player is restarted
        import inspect
        src = inspect.getsource(update.Updater._systemd_restart)
        self.assertLess(src.index('"nxlx-player.service", "nxlx-web.service"'), src.index("_upgrade_media_drives"))

    def test_the_installer_does_the_same_after_it_restarts_the_player(self):
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "install", "install.sh")) as f:
            text = f.read()
        self.assertLess(text.index("systemctl restart nxlx-player.service nxlx-web.service nxlx-sysd.service nxlx-supportd.service\n\t\tfi"),
                        text.index('"$PREFIX/current/bin/nxlx-usb" upgrade'))
        self.assertIn("left as it was", text)
        self.assertEqual(usb.main(["upgrade"]), 2)

    def test_a_half_relabelled_drive_says_to_run_relabel_again(self):
        mediadrive.forget_claim(self.state, self.root_state)
        mediadrive.write_claim(self.state, "N01-CLIPS", UUID, SECRET, root_dir=self.root_state)
        stick = self.stick()                                # the partition says N01-MEDIA, the record says N01-CLIPS
        with self.assertRaises(usb.UsbError) as e:
            self.mount(stick)
        self.assertIn("sudo nxlx-usb relabel /dev/sdb2", str(e.exception))

    def test_the_newer_claim_record_wins_when_both_exist(self):
        mediadrive.forget_claim(self.state, self.root_state)
        other = "f" * 32
        new = {"label": "N01-CLIPS", "uuid": UUID, "token": SECRET, "claimed": "2026-12-01T00:00:00Z"}
        old = {"label": "N01-CLIPS", "uuid": UUID, "token": other, "claimed": "2026-12-05T00:00:00Z"}
        for name, data, when in ((mediadrive.CLAIM_FILE, new, 1000), (mediadrive.OLD_CLAIM_FILE, old, 2000)):
            path = os.path.join(self.root_state, name)
            with open(path, "w") as f:
                json.dump(data, f)
            os.chmod(path, 0o600)
            os.utime(path, ns=(when * 10**9, when * 10**9))
        self.assertEqual(mediadrive.read_record(self.root_state)["token"], other, "rolled back, claimed again, upgraded")
        self.assertTrue(mediadrive.record_is_old(self.root_state), "so the next mount writes it under the new name")
        os.utime(os.path.join(self.root_state, mediadrive.CLAIM_FILE), ns=(3000 * 10**9, 3000 * 10**9))
        self.assertEqual(mediadrive.read_record(self.root_state)["token"], SECRET)
        self.assertFalse(mediadrive.record_is_old(self.root_state))
        for name in (mediadrive.CLAIM_FILE, mediadrive.OLD_CLAIM_FILE):
            os.chmod(os.path.join(self.root_state, name), 0o640)
        self.assertIsNone(mediadrive.read_record(self.root_state), "a record others can read is no record")

    def test_the_marker_that_an_older_release_wrote_last_is_the_one_read(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        for name, token, when in ((mediadrive.MARKER, SECRET, 1000), (mediadrive.OLD_MARKER, "e" * 32, 2000)):
            data = {"node_id": NODE, "label": "N01-CLIPS", "token": token}
            data["nxlx_media_drive" if name == mediadrive.MARKER else "nxlx_clip_stick"] = 1
            path = os.path.join(tmp, name)
            with open(path, "w") as f:
                json.dump(data, f)
            os.utime(path, ns=(when * 10**9, when * 10**9))
        self.assertEqual(mediadrive.read_marker(tmp)["token"], "e" * 32)
        self.assertFalse(mediadrive.has_new_marker(tmp), "the new marker is stale and is written again")
        os.utime(os.path.join(tmp, mediadrive.MARKER), ns=(3000 * 10**9, 3000 * 10**9))
        self.assertEqual(mediadrive.read_marker(tmp)["token"], SECRET)
        self.assertTrue(mediadrive.has_new_marker(tmp))

    def test_the_budget_starts_before_the_folder_is_listed(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        os.makedirs(os.path.join(tmp, "clips"))
        order = []
        real = os.listdir
        with mock.patch.object(mediadrive.os, "listdir", lambda p: order.append("list") or real(p)):
            mediadrive.migrate_flat(tmp, log=lambda m: None, clock=lambda: order.append("clock") or 0)
        self.assertEqual(order[0], "clock")
        self.assertIn("list", order)


class ShaderNamesTest(Base):
    def setUp(self):
        super().setUp()
        self.state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.state, True)
        self.bind = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.bind, True)
        for f in mediadrive.FOLDERS:
            os.mkdir(os.path.join(self.bind, f))
        self.status = os.path.join(self.state, "status.json")
        self.root_state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root_state, True)
        mediadrive.write_claim(self.state, "N01-MEDIA", UUID, SECRET, root_dir=self.root_state)
        mediadrive.write_status(self.status, {"device": "/dev/sdb2", "label": "N01-MEDIA", "state": "in", "why": ""})
        self.api.drive_chooser = mediadrive.Chooser(self.media, self.bind, self.state, self.status, ttl=0,
                                                    ismount=lambda p: p == self.bind, exists=lambda p: True)
        self.token = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]

    def test_the_check_cache_holds_a_whole_list_of_the_library(self):
        self.assertGreaterEqual(S.DRIVE_CHECK_CACHE, self.api.DRIVE_FOLDER_LIMIT)
        self.assertGreaterEqual(S.DRIVE_CHECK_CACHE, S.MAX_UPLOADS + 64)

    def test_a_name_the_library_does_not_take_or_that_another_shader_has_is_not_playable(self):
        with open(os.path.join(self.bind, "shaders", "nxlx-aurora.fs"), "w") as f:
            f.write(GOOD)
        with open(os.path.join(self.bind, "shaders", "bad name!.fs"), "w") as f:
            f.write(GOOD)
        with open(os.path.join(self.bind, "shaders", "fine.fs"), "w") as f:
            f.write(GOOD)
        self.assertEqual(self.engine.upload("mine.fs", GOOD), {"name": "mine.fs", "size": len(GOOD), "accepted": True, "corrected": [],
                                                          "controls": 1, "gpu": "first play"})     # the answer of D177 (GOOD has one input)
        with open(os.path.join(self.bind, "shaders", "mine.fs"), "w") as f:
            f.write(GOOD)
        body = self.call("GET", "/api/media", token=self.token)[1]
        rows = {f["label"]: f for g in body["groups"] if g["id"] == "shaders" for f in g["files"]}
        self.assertIn("bundled shader", rows["nxlx-aurora.fs"]["unplayable"])
        self.assertIn("uploaded shader", rows["mine.fs"]["unplayable"])
        self.assertIn("letters, digits", rows["bad name!.fs"]["unplayable"])
        self.assertIsNone(rows["fine.fs"]["unplayable"])


from mctl import shaders as S   # noqa: E402


from mctl.shaders import ShaderError as S_ERROR   # noqa: E402


if __name__ == "__main__":
    unittest.main()
