# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The NDI input is opt-in per box (D62, decided 2026-10-08): what root's one command does and in
which order, what a box that did not opt in looks like to the panel, and that a support session is treated for NDI
exactly as for Streams. Driven with a fake root folder and fake commands: NOTHING here ran groupadd, apt-get or
systemctl, and nothing ran on Linux or a Pi. The real commands under a real systemd are tests/real_install_test.sh
(the CI runner), and the device steps N0 to N18 in tools/DEVICE-TESTING.md."""
import inspect
import io
import json
import os
import shutil
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

from mctl import ndi, ndisetup, paths, server
from mctl import support as sp
from tests.test_server import ServerBase
from tests.test_support import TUNNEL, SupportBase


class Commands:
    """Stands in for running a command: notes it, and answers with an exit status."""

    def __init__(self, fail=()):
        self.ran, self.fail = [], tuple(fail)

    def __call__(self, command):
        self.ran.append(" ".join(command))
        return 1 if any(self.ran[-1].startswith(f) for f in self.fail) else 0


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.said = []

    def p(self, path):
        return self.root + path

    def read(self, path):
        with open(self.p(path)) as f:
            return f.read()

    def tree(self):
        return sorted(os.path.join(d, n)[len(self.root):] for d, _dirs, names in os.walk(self.root) for n in names)


class FilesTest(Base):
    def test_a_box_starts_out_not_opted_in_and_three_files_are_all_that_opting_in_writes(self):
        self.assertFalse(ndisetup.opted_in(self.root))
        ndisetup.write_units(self.root, "/opt/nxlx")
        self.assertTrue(ndisetup.opted_in(self.root))
        self.assertEqual(self.tree(), ["/etc/systemd/system/nxlx-ndi.service",
                                       "/etc/systemd/system/nxlx-player.service.d/50-nxlx-ndi.conf",
                                       "/etc/systemd/system/nxlx-web.service.d/50-nxlx-ndi.conf",
                                       "/etc/tmpfiles.d/nxlx-ndi.conf"])
        # the pipe is made once, by root, in a folder of root's: the helper writes it and cannot unlink, rename or
        # replace it (review of 2026-10-11, M3). 0660 root:nxlx-ndi: the helper writes by its group, the player reads by it.
        lines = [l for l in self.read(ndisetup.TMPFILES_PATH).splitlines() if l and not l.startswith("#")]
        self.assertEqual(lines, ["d /run/nxlx-ndi-pipe 0750 root nxlx-ndi -", "p /run/nxlx-ndi-pipe/ndi.fifo 0660 root nxlx-ndi -",
                                 "d /run/nxlx-ndi-config 0750 nxlx-web nxlx-ndi -"])      # the library's configuration file: the panel's to write
        unit = self.read(ndisetup.UNIT_PATH)
        self.assertIn("ExecStart=/opt/nxlx/current/bin/nxlx-ndi\n", unit)
        self.assertNotIn("@NXLX", unit)
        with open(ndisetup.TEMPLATE) as f:                 # nothing but the folder differs from the template the tests pin
            self.assertEqual(unit, f.read().replace("@NXLX_DIR@", "/opt/nxlx/current"))
        self.assertEqual(self.read(ndisetup.WEB_DROPIN), ndisetup.WEB_TEXT)
        self.assertEqual(self.read(ndisetup.PLAYER_DROPIN), ndisetup.PLAYER_TEXT)
        for path in self.tree():
            self.assertEqual(os.stat(self.p(path)).st_mode & 0o777, 0o644, path)
        self.assertEqual([n for n in os.listdir(self.p("/etc/systemd/system")) if n.startswith(".")], [])     # no half-written file left

    def test_the_mark_is_written_last_and_removed_first(self):
        order = []
        real = ndisetup._write
        with mock.patch.object(ndisetup, "_write", lambda path, text: (order.append(path[len(self.root):]), real(path, text))):
            ndisetup.write_units(self.root, "/opt/nxlx")
        self.assertEqual(order, [ndisetup.UNIT_PATH, ndisetup.TMPFILES_PATH, ndisetup.PLAYER_DROPIN, ndisetup.WEB_DROPIN])
        gone = []
        real_unlink = os.unlink
        with mock.patch.object(ndisetup.os, "unlink", lambda path: (gone.append(path[len(self.root):]), real_unlink(path))):
            ndisetup.remove_units(self.root)
        self.assertEqual(gone, [ndisetup.WEB_DROPIN, ndisetup.PLAYER_DROPIN, ndisetup.TMPFILES_PATH, ndisetup.UNIT_PATH])
        self.assertEqual(self.tree(), [])
        self.assertEqual(os.listdir(self.p("/etc/systemd/system")), [])       # the two folders went too
        ndisetup.remove_units(self.root)                   # and again, on a box that has none of it: nothing to do, no error

    def test_a_template_that_cannot_be_read_or_a_bad_folder_writes_nothing(self):
        with self.assertRaises(OSError):
            ndisetup.write_units(self.root, "/opt/nxlx", template=self.p("/missing"))
        for bad in ("opt/nxlx", "/opt", "/opt/nxlx; rm -rf /", "/opt/../etc", "/opt/nxlx\n", "", None, "/opt/p vj"):
            with self.assertRaises(ndisetup.SetupError, msg=repr(bad)):
                ndisetup.write_units(self.root, bad)
        self.assertEqual(self.tree(), [])
        self.assertFalse(ndisetup.opted_in(self.root))

    def test_removing_leaves_somebody_elses_drop_in_and_its_folder(self):
        ndisetup.write_units(self.root, "/opt/nxlx")
        other = "/etc/systemd/system/nxlx-web.service.d/90-owner.conf"
        with open(self.p(other), "w") as f:
            f.write("[Service]\nEnvironment=X=1\n")
        ndisetup.remove_units(self.root)
        self.assertEqual(self.tree(), [other])
        self.assertFalse(ndisetup.opted_in(self.root))

    def test_a_link_is_not_a_mark_and_is_never_written_through(self):
        target = self.p("/elsewhere")
        os.makedirs(self.p("/etc/systemd/system/nxlx-web.service.d"))
        os.symlink(target, self.p(ndisetup.WEB_DROPIN))
        with open(target, "w") as f:
            f.write("x")
        self.assertFalse(ndisetup.opted_in(self.root))
        with self.assertRaises(ndisetup.SetupError):
            ndisetup.write_units(self.root, "/opt/nxlx")
        self.assertEqual(self.read("/elsewhere"), "x")
        self.assertFalse(ndisetup.opted_in(self.root))
        # a folder that is a link is refused as well
        root2 = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root2, True)
        os.makedirs(root2 + "/etc/systemd/system")
        os.makedirs(root2 + "/planted")
        os.symlink(root2 + "/planted", root2 + "/etc/systemd/system/nxlx-player.service.d")
        with self.assertRaises(ndisetup.SetupError):
            ndisetup.write_units(root2, "/opt/nxlx")
        self.assertEqual(os.listdir(root2 + "/planted"), [])
        self.assertFalse(ndisetup.opted_in(root2))         # the mark comes last, so a setup that stopped is not a box that opted in

    def test_the_install_folder_is_read_from_what_the_installer_wrote(self):
        self.assertEqual(ndisetup.read_prefix(self.root), "/opt/nxlx")
        os.makedirs(self.p("/etc/nxlx"))
        for text, want in (('{"version": "1", "prefix": "/srv/box/nxlx", "user": "x"}', "/srv/box/nxlx"), ("not json", "/opt/nxlx"),
                           ('["a"]', "/opt/nxlx"), ('{"user": "x"}', "/opt/nxlx")):
            with open(self.p(ndisetup.INSTALL_JSON), "w") as f:
                f.write(text)
            self.assertEqual(ndisetup.read_prefix(self.root), want, text)
        with open(self.p(ndisetup.INSTALL_JSON), "w") as f:
            f.write('{"prefix": "/opt/nxlx\\nExecStartPre=/bin/evil"}')
        with self.assertRaises(ndisetup.SetupError):
            ndisetup.read_prefix(self.root)


class RefreshTest(Base):
    """What install.sh calls at every install and update."""

    def test_a_box_that_did_not_opt_in_is_left_exactly_as_it_is(self):
        run = Commands()
        account = mock.Mock()
        self.assertFalse(ndisetup.refresh(self.root, "/opt/nxlx", run=run, say=self.said.append, account=account))
        self.assertEqual((self.tree(), run.ran, account.call_count, self.said), ([], [], 0, []))
        out = io.StringIO()
        self.assertEqual(ndisetup.refresh_main(["--root", self.root, "--prefix", "/opt/nxlx"], out), 0)
        self.assertEqual((self.tree(), out.getvalue()), ([], ""))

    def test_a_box_that_opted_in_keeps_its_helper_and_gets_the_unit_of_the_new_program(self):
        ndisetup.write_units(self.root, "/opt/nxlx")
        for path in (ndisetup.UNIT_PATH, ndisetup.PLAYER_DROPIN):          # what an older version wrote, or a file that went missing
            with open(self.p(path), "w") as f:
                f.write("old\n")
        os.unlink(self.p(ndisetup.PLAYER_DROPIN))
        account = mock.Mock()
        out = io.StringIO()
        self.assertEqual(ndisetup.refresh_main(["--root", self.root + "/", "--prefix", "/srv/box/nxlx"], out), 0)
        self.assertIn("ExecStart=/srv/box/nxlx/current/bin/nxlx-ndi\n", self.read(ndisetup.UNIT_PATH))
        self.assertEqual(self.read(ndisetup.PLAYER_DROPIN), ndisetup.PLAYER_TEXT)
        self.assertTrue(ndisetup.opted_in(self.root))
        self.assertIn("written again", out.getvalue())
        # in a staged tree no account is touched; on the box itself the account comes before the files
        self.assertTrue(ndisetup.refresh(self.root, "/opt/nxlx", run=Commands(), say=self.said.append, account=account))
        self.assertEqual(account.call_count, 0)
        order = []
        with mock.patch.object(ndisetup, "opted_in", lambda root="": True), \
                mock.patch.object(ndisetup, "write_units", lambda root, prefix: order.append(("write", root, prefix))):
            self.assertTrue(ndisetup.refresh("", "/opt/nxlx", run=Commands(), say=self.said.append,
                                             account=lambda run, say: order.append("account")))
        self.assertEqual(order, ["account", ("write", "", "/opt/nxlx")])

    def test_the_help_says_whose_folder_root_is(self):
        out = io.StringIO()
        self.assertEqual(ndisetup.refresh_main(["--help"], out), 2)
        self.assertIn("the installer's own --stage folder and is trusted", out.getvalue())
        self.assertIn("never a path somebody else can write", ndisetup.refresh.__doc__)

    def test_it_never_installs_a_package_or_starts_anything_and_bad_arguments_change_nothing(self):
        body = inspect.getsource(ndisetup.refresh)
        for never in ("apt", "systemctl", "missing_packages", "enable("):
            self.assertNotIn(never, body, never)
        ndisetup.write_units(self.root, "/opt/nxlx")
        before = self.read(ndisetup.UNIT_PATH)
        out = io.StringIO()
        self.assertEqual(ndisetup.refresh_main(["--root", self.root, "--prefix", "/opt"], out), 1)       # a prefix the installer would refuse
        self.assertEqual(ndisetup.refresh_main(["--root", self.root, "--frobnicate"], out), 2)
        self.assertEqual(ndisetup.refresh_main(["--root"], out), 2)
        self.assertEqual(self.read(ndisetup.UNIT_PATH), before)
        if os.geteuid() != 0:                              # on the box itself it is root's to run
            self.assertEqual(ndisetup.refresh_main([], out), 1)
            self.assertIn("sudo", out.getvalue())


class Accounts:
    """A fake passwd and group file that groupadd and useradd, as run by the code under test, fill in.
    users: name -> (uid, gid, shell); groups: name -> (gid, members)."""

    NOLOGIN = "/usr/sbin/nologin"

    def __init__(self, users=None, groups=None, fail=()):
        self.users, self.groups, self.ran, self.fail = dict(users or {}), dict(groups or {}), [], tuple(fail)

    def run(self, command):
        self.ran.append(" ".join(command))
        if command[0] in self.fail:
            return 1
        if command[0] == "groupadd":
            self.groups[command[-1]] = (900, [])
        elif command[0] == "useradd":
            self.users[command[-1]] = (901, self.groups[command[command.index("--gid") + 1]][0], command[command.index("--shell") + 1])
        return 0

    def user(self, name):
        if name not in self.users:
            return None
        uid, gid, shell = self.users[name]
        return types.SimpleNamespace(pw_name=name, pw_uid=uid, pw_gid=gid, pw_shell=shell)

    def group(self, name):
        return types.SimpleNamespace(gr_name=name, gr_gid=self.groups[name][0], gr_mem=self.groups[name][1]) if name in self.groups else None

    def all(self):
        return [self.group(n) for n in self.groups]

    def everyone(self):
        return [self.user(n) for n in self.users]

    def check(self):
        return ndisetup.check_account(user=self.user, group=self.group, groups=self.all, users=self.everyone)

    def ensure(self, run=None, say=None):
        return ndisetup.ensure_account(run=self.run, say=lambda m: None, user=self.user, group=self.group, groups=self.all, users=self.everyone)


class AccountTest(unittest.TestCase):
    def test_the_group_then_the_account_with_no_home_no_shell_and_no_other_group(self):
        a = Accounts(users={"nxlx-web": (800, 800, Accounts.NOLOGIN)}, groups={"nxlx-svc": (800, [])})
        a.check()                                          # an account that is not there yet is nothing to refuse
        a.ensure()
        self.assertEqual(a.ran, ["groupadd --system nxlx-ndi",
                                 "useradd --system --no-create-home --shell /usr/sbin/nologin --gid nxlx-ndi nxlx-ndi"])
        self.assertEqual(a.users["nxlx-ndi"][1], a.groups["nxlx-ndi"][0])
        self.assertEqual(a.groups["nxlx-svc"], (800, []))       # nobody was put into group nxlx-svc
        a.ran.clear()
        a.ensure()                                         # again: nothing to do
        self.assertEqual(a.ran, [])

    def test_an_account_that_is_in_another_group_is_refused_not_repaired(self):
        ok = (901, 900, Accounts.NOLOGIN)
        for groups in ({"nxlx-ndi": (900, []), "nxlx-svc": (800, ["nxlx-ndi"])}, {"nxlx-ndi": (900, []), "video": (44, ["x", "nxlx-ndi"])}):
            a = Accounts(users={"nxlx-ndi": ok}, groups=groups)
            with self.assertRaises(ndisetup.SetupError) as e:
                a.ensure()
            self.assertIn("no other group", str(e.exception))
            self.assertEqual(a.ran, [])
        a = Accounts(users={"nxlx-ndi": (901, 800, Accounts.NOLOGIN)}, groups={"nxlx-ndi": (900, []), "nxlx-svc": (800, [])})      # its own group is nxlx-svc
        with self.assertRaises(ndisetup.SetupError):
            a.ensure()
        self.assertEqual(a.ran, [])

    def test_an_account_that_is_root_shares_a_number_or_can_log_in_is_refused(self):
        """Review L5: the group checks alone took an account nxlx-ndi with uid 0, with another account's uid, or with
        a shell. Each is refused before anything is made, also when the group is still missing."""
        groups = {"nxlx-ndi": (900, []), "nxlx-svc": (800, [])}
        for users, words in (({"nxlx-ndi": (0, 900, Accounts.NOLOGIN)}, "root under another name"),
                             ({"nxlx-ndi": (800, 900, Accounts.NOLOGIN), "nxlx-web": (800, 800, Accounts.NOLOGIN)}, "shares its number with nxlx-web"),
                             ({"nxlx-ndi": (901, 900, "/bin/bash")}, "has a login shell (/bin/bash)"),
                             ({"nxlx-ndi": (901, 900, "")}, "has a login shell")):
            for g in (groups, {"nxlx-svc": (800, [])}):
                a = Accounts(users=users, groups=g)
                with self.assertRaises(ndisetup.SetupError, msg=words) as e:
                    a.ensure()
                self.assertIn(words, str(e.exception))
                self.assertEqual(a.ran, [], words)         # nothing was made, not the group either
                with self.assertRaises(ndisetup.SetupError):
                    a.check()
        for shell in ndisetup.NO_LOGIN:                    # every way of saying "no login" is taken
            Accounts(users={"nxlx-ndi": (901, 900, shell)}, groups=groups).ensure()

    def test_a_group_that_is_roots_shares_its_number_or_has_members_is_refused(self):
        """Second review, M2: only the account's number was looked at. A group nxlx-ndi with gid 0 was taken, and so
        was one that shares its number with group nxlx-svc while no account exists yet: useradd --gid nxlx-ndi then puts
        the helper into nxlx-svc's number, which is what D62 forbids."""
        ok = (901, 900, Accounts.NOLOGIN)
        for users, groups, words in (
                ({"nxlx-ndi": (901, 0, Accounts.NOLOGIN)}, {"nxlx-ndi": (0, [])}, "root's group under another name"),
                ({}, {"nxlx-ndi": (0, [])}, "root's group under another name"),
                ({}, {"nxlx-ndi": (800, []), "nxlx-svc": (800, [])}, "shares its number with nxlx-svc"),
                ({"nxlx-ndi": (901, 800, Accounts.NOLOGIN)}, {"nxlx-ndi": (800, []), "nxlx-svc": (800, [])}, "shares its number with nxlx-svc"),
                ({"nxlx-ndi": ok}, {"nxlx-ndi": (900, ["mallory"])}, "has members (mallory)"),
                ({}, {"nxlx-ndi": (900, ["nxlx-web", "gigbox"])}, "has members (gigbox, nxlx-web)"),
                ({"nxlx-ndi": ok, "guest": (1001, 900, "/bin/bash")}, {"nxlx-ndi": (900, [])}, "is the own group of guest")):
            a = Accounts(users=users, groups=groups)
            with self.assertRaises(ndisetup.SetupError, msg=words) as e:
                a.ensure()
            self.assertIn(words, str(e.exception))
            self.assertIn("nothing was set up", str(e.exception))
            self.assertEqual(a.ran, [], words)             # no account is made into such a group
            with self.assertRaises(ndisetup.SetupError):
                a.check()
        # the account named as a member of its own group is what some tools write, and is fine
        Accounts(users={"nxlx-ndi": ok}, groups={"nxlx-ndi": (900, ["nxlx-ndi"]), "nxlx-svc": (800, [])}).ensure()

    def test_an_account_that_comes_out_of_useradd_wrong_is_refused_and_the_words_are_true(self):
        """Second review, L2: the look after groupadd and useradd had no test, and its refusal said "nothing was set
        up" about an account that had just been made."""
        class Meddling(Accounts):                          # a box whose rules for new accounts add a group, or a shell
            def __init__(self, how, **kw):
                super().__init__(**kw)
                self.how = how

            def run(self, command):
                code = super().run(command)
                if command[0] == "useradd" and self.how == "group":
                    self.groups["users"] = (100, ["nxlx-ndi"])
                if command[0] == "useradd" and self.how == "shell":
                    uid, gid, _shell = self.users["nxlx-ndi"]
                    self.users["nxlx-ndi"] = (uid, gid, "/bin/sh")
                return code
        for how, words in (("group", "is also in users"), ("shell", "has a login shell (/bin/sh)")):
            a = Meddling(how, groups={"nxlx-svc": (800, [])})
            with self.assertRaises(ndisetup.SetupError) as e:
                a.ensure()
            said = str(e.exception)
            self.assertIn(words, said)
            self.assertNotIn("nothing was set up", said)   # something was: the group and the account
            self.assertIn("it was made a moment ago by this command", said)
            self.assertIn("sudo deluser nxlx-ndi; sudo delgroup nxlx-ndi", said)
            self.assertEqual([c.split()[0] for c in a.ran], ["groupadd", "useradd"])
        # an account that was there before and is wrong is still said as "nothing was set up"
        a = Accounts(users={"nxlx-ndi": (901, 900, "/bin/sh")}, groups={"nxlx-ndi": (900, [])})
        with self.assertRaises(ndisetup.SetupError) as e:
            a.ensure()
        self.assertIn("nothing was set up", str(e.exception))

    def test_a_command_that_fails_stops_the_setup(self):
        for fail in ("groupadd", "useradd"):
            a = Accounts(fail=(fail,))
            with self.assertRaises(ndisetup.SetupError, msg=fail):
                a.ensure()
            self.assertEqual(a.ran[-1].split()[0], fail)


class EnableTest(Base):
    """`sudo nxlx-ndi-runtime install ...`, the part after the library: the opt-in. Every command it runs, in order.
    The files are the real ones, written into a fake root; only the commands and the accounts are stand-ins."""

    def setUp(self):
        super().setUp()
        self.slept = []

    def enable(self, run, missing=(), systemd=True, apt=True, account=None, overlay=False, **more):
        def files(root, prefix, template=None):
            run.ran.append("FILES %s" % prefix)
            return real(root, prefix, template)
        real = ndisetup.write_units
        with mock.patch.object(ndisetup, "missing_packages", lambda root="": list(missing)), \
                mock.patch.object(ndisetup, "write_units", files):
            return ndisetup.enable(run=run, say=self.said.append, systemd=lambda: systemd, root=self.root,
                                   account=account or (lambda run, say: run.ran.append("ACCOUNT")),
                                   which=lambda name: "/usr/bin/apt-get" if apt else None,
                                   check=more.get("check", lambda root: ndisetup.check(root, account=lambda: None)),
                                   sleep=self.slept.append, overlay=lambda: overlay)

    UP = ["systemctl is-active --quiet nxlx-ndi.service"] * 3

    def test_everything_it_does_and_the_order(self):
        run = Commands()
        self.assertIs(self.enable(run, missing=["avahi-daemon", "libavahi-client3"]), True)
        self.assertEqual(run.ran, ["apt-get install -y --no-install-recommends avahi-daemon libavahi-client3",
                                   "ACCOUNT", "FILES /opt/nxlx",
                                   "systemd-tmpfiles --create /etc/tmpfiles.d/nxlx-ndi.conf",       # the pipe's folder and the pipe, as at boot
                                   "systemctl daemon-reload", "systemctl enable nxlx-ndi.service", "systemctl restart nxlx-ndi.service"]
                         + self.UP + ["systemctl try-restart nxlx-web.service nxlx-player.service"])
        self.assertTrue(ndisetup.opted_in(self.root))
        self.assertIn("ExecStart=/opt/nxlx/current/bin/nxlx-ndi\n", self.read(ndisetup.UNIT_PATH))
        self.assertIn("the screen goes dark for a moment", " ".join(self.said))
        self.assertIn("NDI is set up on this node", self.said[-1])
        self.assertIn("was running 3 seconds after its start", self.said[-1])
        self.assertEqual(self.slept, [1, 1, 1])

    def test_nothing_is_installed_where_avahi_is_already_there(self):
        run = Commands()
        self.enable(run)
        self.assertEqual([c for c in run.ran if "apt" in c], [])
        self.assertEqual(run.ran[:2], ["ACCOUNT", "FILES /opt/nxlx"])

    def test_no_network_for_apt_is_said_and_is_not_the_end(self):
        run = Commands(fail=("apt-get",))
        self.enable(run, missing=["avahi-daemon"])
        self.assertIn("systemctl restart nxlx-ndi.service", run.ran)
        self.assertIn("sudo apt-get install avahi-daemon", " ".join(self.said))
        run = Commands()
        self.enable(run, missing=["avahi-daemon"], apt=False)                 # not a Debian: said, nothing run for it
        self.assertEqual([c for c in run.ran if "apt" in c], [])
        self.assertIn("no apt-get here", " ".join(self.said))

    def test_a_prefix_or_a_template_that_is_refused_stops_it_before_anything_is_changed(self):
        """Review L1: the install folder and the unit's template were looked at only after apt and the account, so a
        box whose install.json holds a folder written another way got a package and an account and then an error."""
        os.makedirs(self.p("/etc/nxlx"))
        for written in ("/opt/nxlx/", "/opt//mctl", "/opt/nxlx\nExecStartPre=/bin/evil", "relative/pvj"):
            with open(self.p(ndisetup.INSTALL_JSON), "w") as f:
                json.dump({"prefix": written}, f)
            run = Commands()
            with self.assertRaises(ndisetup.SetupError, msg=written):
                self.enable(run, missing=["avahi-daemon"])
            self.assertEqual((run.ran, self.tree()), ([], ["/etc/nxlx/install.json"]), written)
            with self.assertRaises(ndisetup.SetupError):   # and the command asks before it copies the library
                ndisetup.check(self.root, account=lambda: None)
        os.unlink(self.p(ndisetup.INSTALL_JSON))
        with mock.patch.object(ndisetup, "TEMPLATE", self.p("/no/such/template")):
            run = Commands()
            with self.assertRaises(OSError):
                self.enable(run, missing=["avahi-daemon"])
        self.assertEqual((run.ran, self.tree()), ([], []))

    def test_an_account_that_is_refused_stops_it_before_a_package_is_installed(self):
        """Review L1, second half: the refusal of an account came after avahi."""
        bad = Accounts(users={"nxlx-ndi": (901, 900, Accounts.NOLOGIN)}, groups={"nxlx-ndi": (900, []), "nxlx-svc": (800, ["nxlx-ndi"])})
        run = Commands()
        with self.assertRaises(ndisetup.SetupError) as e:
            self.enable(run, missing=["avahi-daemon"], check=lambda root: ndisetup.check(root, account=bad.check))
        self.assertIn("no other group", str(e.exception))
        self.assertEqual((run.ran, self.tree(), bad.ran), ([], [], []))

    def test_a_step_that_fails_after_the_files_were_written_undoes_them_on_a_box_that_was_not_set_up(self):
        """Review L2: a failing daemon-reload, enable or restart left the mark, so the box counted as opted in."""
        for fail, last in (("systemctl daemon-reload", "systemctl daemon-reload"), ("systemctl enable", "systemctl enable nxlx-ndi.service"),
                           ("systemctl restart", "systemctl restart nxlx-ndi.service")):
            run = Commands(fail=(fail,))
            self.said.clear()
            with self.assertRaises(ndisetup.SetupError, msg=fail):
                self.enable(run)
            done = run.ran[:run.ran.index(last) + 1]
            self.assertEqual(done[-1], last)
            self.assertNotIn("systemctl try-restart nxlx-web.service nxlx-player.service", run.ran)      # nothing later ran
            self.assertEqual(run.ran[len(done):], ["systemctl disable --now nxlx-ndi.service", "systemctl daemon-reload"], fail)
            self.assertFalse(ndisetup.opted_in(self.root), fail)
            self.assertEqual(self.tree(), [], fail)
            self.assertIn("the setup failed and was undone: this node is not set up for NDI", " ".join(self.said))

    def test_something_in_the_place_of_a_file_is_refused_before_anything_is_changed(self):
        """Second review, M1, the first half: a folder or a link where one of the three files goes is found by the
        check, before a package, an account or a file."""
        for path, make in ((ndisetup.WEB_DROPIN, "folder"), (ndisetup.WEB_DROPIN, "link"), (ndisetup.UNIT_PATH, "folder"),
                           (ndisetup.PLAYER_DROPIN, "link"), (os.path.dirname(ndisetup.PLAYER_DROPIN), "link"),
                           (os.path.dirname(ndisetup.WEB_DROPIN), "file")):
            self.root = tempfile.mkdtemp()
            self.addCleanup(shutil.rmtree, self.root, True)
            os.makedirs(os.path.dirname(self.p(path)))
            if make == "folder":
                os.makedirs(self.p(path))
            elif make == "link":
                os.symlink(self.p("/elsewhere"), self.p(path))
            else:
                open(self.p(path), "w").close()
            before = self.tree()
            run = Commands()
            with self.assertRaises(ndisetup.SetupError, msg=(path, make)) as e:
                self.enable(run, missing=["avahi-daemon"])
            self.assertIn("nothing was changed", str(e.exception))
            self.assertIn("remove it by hand", str(e.exception))
            self.assertEqual((run.ran, self.tree()), ([], before), (path, make))
            self.assertFalse(os.path.lexists(self.p("/elsewhere")))

    def test_a_file_that_cannot_be_written_undoes_the_ones_that_were(self):
        """Second review, M1: write_units was outside the part that is undone, and only SetupError was caught. With
        a folder in the place of the mark (here past the check, as if it appeared in between) the unit and the
        player's drop-in were written and stayed, under an error that said nothing had been written."""
        os.makedirs(self.p(ndisetup.WEB_DROPIN))           # a folder where the mark goes; the box is not set up
        run = Commands()
        with self.assertRaises(ndisetup.SetupError) as e:
            self.enable(run, check=lambda root: None)
        self.assertNotIn("nothing was written", str(e.exception))
        self.assertIn("it was not written", str(e.exception))
        for path in (ndisetup.UNIT_PATH, ndisetup.PLAYER_DROPIN):
            self.assertFalse(os.path.lexists(self.p(path)), path)
        self.assertFalse(ndisetup.opted_in(self.root))
        self.assertTrue(os.path.isdir(self.p(ndisetup.WEB_DROPIN)))            # not this command's to remove; it says so
        said = " ".join(self.said)
        self.assertIn("the setup failed and was undone: this node is not set up for NDI", said)
        self.assertIn("50-nxlx-ndi.conf could not be removed", said)
        self.assertEqual(run.ran, ["ACCOUNT", "FILES /opt/nxlx", "systemctl disable --now nxlx-ndi.service", "systemctl daemon-reload"])

    def test_a_disk_that_is_full_or_read_only_undoes_the_setup_too(self):
        real = ndisetup._write
        for failing in (ndisetup.PLAYER_DROPIN, ndisetup.WEB_DROPIN):
            def write(path, text, failing=failing):
                if path.endswith(failing):
                    raise OSError(28, "No space left on device")
                return real(path, text)
            run = Commands()
            self.said.clear()
            with mock.patch.object(ndisetup, "_write", write):
                with self.assertRaises(OSError):
                    self.enable(run)
            self.assertEqual(self.tree(), [], failing)
            self.assertFalse(ndisetup.opted_in(self.root))
            self.assertIn("the setup failed and was undone", " ".join(self.said))
            self.assertNotIn("systemctl enable nxlx-ndi.service", run.ran)
        # and the command says it in words and ends with an error
        out = io.StringIO()

        class Setup(FakeSetup):
            def enable(self, say):
                raise OSError(30, "Read-only file system")
        with mock.patch.object(ndi.os, "geteuid", lambda: 0), mock.patch.object(ndi, "install_runtime", lambda source: "/opt/nxlx-ndi/libndi.so.6"):
            self.assertEqual(ndi.runtime_main(["install", "/sdk"], out, setup=Setup()), 1)
        self.assertIn("Read-only file system", out.getvalue())

    def test_a_step_that_fails_on_a_box_that_was_already_set_up_leaves_it_set_up(self):
        self.enable(Commands())
        before = self.tree()
        run = Commands(fail=("systemctl restart",))
        self.said.clear()
        with self.assertRaises(ndisetup.SetupError):
            self.enable(run)                               # run again, to repair or for a newer library
        self.assertTrue(ndisetup.opted_in(self.root))
        self.assertEqual(self.tree(), before)
        self.assertNotIn("systemctl disable --now nxlx-ndi.service", run.ran)
        self.assertNotIn("undone", " ".join(self.said))

    def test_a_helper_that_does_not_stay_up_is_said_and_is_not_called_running(self):
        """Review L3: the unit is Type=simple, so `restart` answers 0 for a helper that ends at once."""
        run = Commands(fail=("systemctl is-active",))
        self.assertIs(self.enable(run), False)
        self.assertIn("NOT running", self.said[-1])
        self.assertIn("journalctl -u nxlx-ndi", self.said[-1])
        self.assertNotIn("installed and running", " ".join(self.said))
        self.assertNotIn("was running", " ".join(self.said))
        self.assertTrue(ndisetup.opted_in(self.root))      # left in place, to be looked at on the box
        self.assertIn("systemctl try-restart nxlx-web.service nxlx-player.service", run.ran)
        self.assertEqual(run.ran.count("systemctl is-active --quiet nxlx-ndi.service"), 1)       # the first "no" is the answer

        class Later(Commands):                             # up at first, gone at the third look
            def __call__(self, command):
                super().__call__(command)
                return 1 if self.ran.count("systemctl is-active --quiet nxlx-ndi.service") == 3 and "is-active" in command else 0
        self.assertIs(self.enable(Later()), False)

    def test_the_panel_or_the_player_not_restarting_is_said(self):
        run = Commands(fail=("systemctl try-restart",))
        self.assertIs(self.enable(run), True)
        self.assertIn("restart the node before using NDI", " ".join(self.said))

    def test_the_account_is_there_before_a_file_names_its_group(self):
        def refuse(run, say):
            raise ndisetup.SetupError("could not create the group nxlx-ndi")
        run = Commands()
        with self.assertRaises(ndisetup.SetupError):
            self.enable(run, account=refuse)
        self.assertEqual((run.ran, self.tree()), ([], []))                    # no file, no reload, no start

    def test_without_a_running_systemd_it_only_enables(self):
        run = Commands()
        self.assertIs(self.enable(run, systemd=False), True)
        self.assertEqual(run.ran, ["ACCOUNT", "FILES /opt/nxlx", "systemctl enable nxlx-ndi.service"])
        self.assertEqual(self.slept, [])

    def test_on_the_read_only_root_it_says_that_the_setup_will_not_last(self):
        run = Commands()
        self.enable(run, overlay=True)
        said = " ".join(self.said)
        for words in ("the read-only root is active", "gone at the next restart", "sudo nxlx-rootfs disable", "sudo nxlx-rootfs enable"):
            self.assertIn(words, said)
        self.assertEqual(self.said.count(ndisetup.OVERLAY_WARNING), 2)        # before it starts and near the end
        self.said.clear()
        self.enable(Commands())
        self.assertNotIn("read-only root", " ".join(self.said))

    def test_what_counts_as_avahi_being_there(self):
        self.assertEqual(ndisetup.missing_packages(self.root), ["avahi-daemon", "libavahi-client3"])
        os.makedirs(self.p("/usr/sbin"))
        os.makedirs(self.p("/usr/lib/aarch64-linux-gnu"))
        for path in ("/usr/sbin/avahi-daemon", "/usr/lib/aarch64-linux-gnu/libavahi-client.so.3"):
            open(self.p(path), "w").close()
        self.assertEqual(ndisetup.missing_packages(self.root), [])
        self.assertEqual([name for name, _files in ndisetup.PACKAGES], ["avahi-daemon", "libavahi-client3"])


class DisableTest(Base):
    def disable(self, run, systemd=True):
        return ndisetup.disable(run=run, say=self.said.append, systemd=lambda: systemd, root=self.root)

    def test_opting_out_stops_and_removes_the_helper_and_leaves_the_account_and_avahi_and_says_so(self):
        ndisetup.write_units(self.root, "/opt/nxlx")
        run = Commands()
        self.disable(run)
        self.assertEqual(run.ran, ["systemctl disable --now nxlx-ndi.service", "systemctl daemon-reload",
                                   "systemctl try-restart nxlx-web.service nxlx-player.service"])
        self.assertEqual(self.tree(), [])
        self.assertFalse(ndisetup.opted_in(self.root))
        said = " ".join(self.said)
        for words in ("Left in place: the account and group nxlx-ndi", "sudo deluser nxlx-ndi", "avahi-daemon and libavahi-client3",
                      "sudo apt-get remove avahi-daemon"):
            self.assertIn(words, said)
        body = inspect.getsource(ndisetup.disable)
        for never in ("userdel", "deluser\"", "groupdel", "\"apt-get\"", "purge"):      # it removes no account and no package itself
            self.assertNotIn(never, body, never)

    def test_on_a_box_that_never_opted_in_it_restarts_nothing(self):
        run = Commands()
        self.disable(run)
        self.assertEqual(run.ran, ["systemctl daemon-reload"])

    def test_something_that_cannot_be_removed_does_not_stop_the_rest(self):
        """Review L6: a folder where the mark should be made unlink raise, and `remove` stopped after disabling the
        helper: the other files and the library stayed."""
        ndisetup.write_units(self.root, "/opt/nxlx")
        os.unlink(self.p(ndisetup.WEB_DROPIN))
        os.makedirs(self.p(ndisetup.WEB_DROPIN + "/inside"))
        run = Commands()
        with self.assertRaises(ndisetup.SetupError) as e:
            self.disable(run)
        self.assertIn("50-nxlx-ndi.conf could not be removed", str(e.exception))
        self.assertIn("remove it by hand", str(e.exception))
        for path in (ndisetup.UNIT_PATH, ndisetup.PLAYER_DROPIN):             # the rest went all the same
            self.assertFalse(os.path.lexists(self.p(path)), path)
        self.assertEqual(run.ran, ["systemctl disable --now nxlx-ndi.service", "systemctl daemon-reload",
                                   "systemctl try-restart nxlx-web.service nxlx-player.service"])
        self.assertIn("Left in place", " ".join(self.said))
        self.assertEqual(len(ndisetup.remove_units(self.root)), 1)            # and it says so again, every time


class FakeSetup:
    SetupError = ndisetup.SetupError
    COMMAND = ndisetup.COMMAND

    def __init__(self, fail=None, opted=False, refuse=None, running=True, left=None):
        self.calls, self.fail, self.opted, self.refuse, self.running, self.left = [], fail, opted, refuse, running, left

    def check(self, root=""):
        self.calls.append("check")
        if self.refuse:
            raise ndisetup.SetupError(self.refuse)

    def enable(self, say):
        self.calls.append("enable")
        if self.fail:
            raise ndisetup.SetupError(self.fail)
        return self.running

    def disable(self, say):
        self.calls.append("disable")
        if self.left:
            raise ndisetup.SetupError(self.left)

    def opted_in(self, root=""):
        return self.opted

    def refresh_main(self, argv, out):
        self.calls.append(("refresh", list(argv)))
        return 0


class CommandTest(Base):
    """`nxlx-ndi-runtime`: one command opts a box in (the library and the helper together), one opts it out."""

    def main(self, argv, setup, library=None):
        out = io.StringIO()

        def install(source):
            setup.calls.append("library")
            if isinstance(library, Exception):
                raise library
            placed = self.p("/opt/nxlx-ndi/libndi.so.6")        # a placed file, so the command can hash what it put there
            os.makedirs(os.path.dirname(placed), exist_ok=True)
            with open(placed, "wb") as f:
                f.write(b"not really a library\n")
            return placed
        with mock.patch.object(ndi.os, "geteuid", lambda: 0), mock.patch.object(ndi, "install_runtime", install), \
                mock.patch.object(ndi, "LIB_DIR", self.p("/opt/nxlx-ndi")):
            code = ndi.runtime_main(argv, out, setup=setup)
        return code, out.getvalue()

    def test_install_asks_what_could_refuse_then_puts_the_library_in_place_then_sets_the_helper_up(self):
        s = FakeSetup()
        code, said = self.main(["install", "/sdk"], s)
        self.assertEqual((code, s.calls), (0, ["check", "library", "enable"]))
        self.assertIn("installed " + self.p("/opt/nxlx-ndi/libndi.so.6"), said)
        # the owner can compare what was placed with the SDK's own copy (review of b46410c, low 5)
        import hashlib
        self.assertIn("sha256 " + hashlib.sha256(b"not really a library\n").hexdigest(), said)

    def test_a_setup_that_would_be_refused_does_not_even_copy_the_library(self):
        s = FakeSetup(refuse="the account nxlx-ndi is also in nxlx-svc and must be in no other group; nothing was set up")
        code, said = self.main(["install", "/sdk"], s)
        self.assertEqual((code, s.calls), (1, ["check"]))
        self.assertIn("must be in no other group", said)

    def test_a_library_that_is_refused_sets_nothing_up(self):
        s = FakeSetup()
        code, said = self.main(["install", "/sdk"], s, library=ndi.NdiError("this file is for x86_64, this node is aarch64"))
        self.assertEqual((code, s.calls), (1, ["check", "library"]))
        self.assertIn("this file is for x86_64", said)

    def test_a_refused_library_through_the_real_command_leaves_no_folder(self):
        """Review M1, through the command itself: nothing else is changed, not even /opt/nxlx-ndi."""
        wrong = self.p("/not-a-library")
        with open(wrong, "w") as f:
            f.write("#!/bin/sh\n" + " " * 80)
        s, out = FakeSetup(), io.StringIO()
        with mock.patch.object(ndi.os, "geteuid", lambda: 0), mock.patch.object(ndi, "LIB_DIR", self.p("/opt/nxlx-ndi")), \
                mock.patch.object(ndi.install_runtime, "__defaults__", (self.p("/opt/nxlx-ndi"), None, False)):
            self.assertEqual(ndi.runtime_main(["install", wrong], out, setup=s), 1)
        self.assertEqual(s.calls, ["check"])
        self.assertFalse(os.path.lexists(self.p("/opt/nxlx-ndi")))

    def test_a_setup_that_fails_is_said_and_is_an_error(self):
        s = FakeSetup(fail="could not create the group nxlx-ndi")
        code, said = self.main(["install", "/sdk"], s)
        self.assertEqual(code, 1)
        self.assertIn("could not create the group nxlx-ndi", said)

    def test_a_helper_that_did_not_stay_up_is_an_error_for_the_command(self):
        self.assertEqual(self.main(["install", "/sdk"], FakeSetup(running=False))[0], 1)
        self.assertEqual(self.main(["install", "/sdk"], FakeSetup(running=True))[0], 0)

    def test_remove_takes_the_helper_off_and_then_the_library(self):
        os.makedirs(self.p("/opt/nxlx-ndi"))
        with open(self.p("/opt/nxlx-ndi/libndi.so.6"), "w") as f:
            f.write("x")
        s = FakeSetup(opted=True)
        code, said = self.main(["remove"], s)
        self.assertEqual((code, s.calls), (0, ["disable"]))
        self.assertFalse(os.path.exists(self.p("/opt/nxlx-ndi")))
        self.assertEqual(self.main(["remove"], FakeSetup())[0], 0)             # nothing there: still fine

    def test_remove_takes_the_library_also_when_something_of_the_helper_could_not_be_removed(self):
        """Review L6: the library stayed when the helper's files could not all be removed."""
        os.makedirs(self.p("/opt/nxlx-ndi"))
        with open(self.p("/opt/nxlx-ndi/libndi.so.6"), "w") as f:
            f.write("x")
        code, said = self.main(["remove"], FakeSetup(opted=True, left="not everything of the NDI helper could be removed: x"))
        self.assertEqual(code, 1)
        self.assertIn("not everything of the NDI helper could be removed", said)
        self.assertIn("removed NDI's library", said)
        self.assertFalse(os.path.exists(self.p("/opt/nxlx-ndi")))

    def test_status_says_whether_the_box_is_set_up_and_names_the_command(self):
        code, said = self.main(["status"], FakeSetup())
        self.assertEqual(code, 0)
        self.assertIn("NDI is not set up on this node; to set it up: " + ndi.SETUP_COMMAND, said)
        self.assertIn("NDI is set up on this node", self.main(["status"], FakeSetup(opted=True))[1])
        self.assertEqual(ndisetup.COMMAND, ndi.SETUP_COMMAND)
        self.assertIn(ndi.SETUP_COMMAND, ndi.NOT_SET_UP)

    def test_the_installers_call_goes_to_the_refresh_and_never_to_the_setup(self):
        s = FakeSetup()
        self.assertEqual(self.main(["refresh", "--root", "/x", "--prefix", "/opt/nxlx"], s)[0], 0)
        self.assertEqual(s.calls, [("refresh", ["--root", "/x", "--prefix", "/opt/nxlx"])])

    def test_the_usage_says_what_install_changes_on_the_box(self):
        code, said = self.main([], FakeSetup())
        self.assertEqual(code, 2)
        for words in ("installs and starts the NDI", "avahi-daemon if it is missing", "restarts the", "nothing of NDI on it",
                      "remove: takes the helper and the library off again", "read its licence", "The owner of the node decides"):
            self.assertIn(words, said)

    def test_without_root_nothing_is_tried(self):
        if os.geteuid() == 0:
            self.skipTest("running as root")
        s = FakeSetup()
        for argv in (["install", "/sdk"], ["remove"]):
            out = io.StringIO()
            self.assertEqual(ndi.runtime_main(argv, out, setup=s), 1)
            self.assertIn("sudo", out.getvalue())
        self.assertEqual(s.calls, [])


class RollbackTest(unittest.TestCase):
    """Review M2: an update or a rollback switches every service to another release. The helper must follow, and a
    release from before the NDI input must not leave a unit that fails for ever."""

    def test_the_updater_restarts_a_running_helper_with_the_release_it_switched_to(self):
        from mctl.update import Updater
        ran = []
        u = Updater(root="", run=lambda command, **kw: ran.append(command))
        real = os.path.isdir
        with mock.patch("os.path.isdir", lambda path: True if path == "/run/systemd/system" else real(path)):
            u._systemd_restart()
        # In this order on purpose of what it costs: the helper before the panel is why an update can restart it twice (D110).
        self.assertEqual(ran, [["systemctl", "try-restart", "nxlx-netd.service"], ["systemctl", "try-restart", "nxlx-ndi.service"],
                               ["systemctl", "try-restart", "nxlx-link.service"],     # or a rollback leaves Link on the network
                               ["systemctl", "restart", "nxlx-player.service", "nxlx-web.service"],
                               ["systemctl", "list-units", "--plain", "--no-legend", "--state=active", "nxlx-usb@*.service"],     # the media drives (D152), after the player
                               ["systemctl", "try-restart", "--no-block", "nxlx-sysd.service"]])     # last: J-055, the new action needs it
        self.assertEqual([c for c in ran if "nxlx-ndi.service" in c], [["systemctl", "try-restart", "nxlx-ndi.service"]])      # alone in its call
        # try-restart, never restart or start: on a box that did not opt in there is no such unit, and nothing is started
        self.assertFalse([c for c in ran if "nxlx-ndi.service" in c and c[1] != "try-restart"])

    def test_the_unit_is_skipped_not_failed_where_its_program_is_not(self):
        with open(ndisetup.TEMPLATE) as f:
            text = f.read()
        unit, service = text.split("[Service]")
        self.assertIn("\nConditionPathExists=@NXLX_DIR@/bin/nxlx-ndi\n", unit)      # in [Unit], and the very file ExecStart names
        self.assertIn("\nExecStart=@NXLX_DIR@/bin/nxlx-ndi\n", service)
        self.assertIn("ConditionPathExists=/opt/nxlx/current/bin/nxlx-ndi\n", ndisetup.unit_text("/opt/nxlx"))
        self.assertNotIn("AssertPathExists", text)         # an assertion that is not met is a failure; a condition is not


class SnapshotOfAStillSourceTest(ServerBase):
    """The first run on a Pi 4 (2026-10-08): with a still NDI source up, GET /api/preview.jpg answered 503
    {"error": "mpv: error running command"}. It is not a fault of the player and it is not an empty screen."""

    def setUp(self):
        super().setUp()
        self.full = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]
        self.fifo = os.path.join(self.tmp, "ndi.fifo")
        self.api.ndi = ndi.Input(Untouchable(), self.fifo, lambda: (True, []), log=lambda *_: None)
        from mctl.player import PlayerError

        def no_picture(path, quality=60, with_text=True):
            raise PlayerError("mpv: error running command")
        self.player.screenshot = no_picture
        self.playing = self.fifo
        self.player.status = lambda: {"running": True, "path": self.playing}

    def test_it_is_said_as_what_it_is_and_not_as_a_fault(self):
        self.api.ndi.current = {"id": "0123456789ab", "name": "Test Patterns"}
        st, body, _ = self.call("GET", "/api/preview.jpg", token=self.full)
        self.assertEqual(st, 409)
        # On the Pi 4 the still picture WAS on the screen while the snapshot failed (2026-10-08): the words say that
        # the snapshot failed and do not put the screen in doubt.
        self.assertIn("no snapshot of this NDI source could be made", body["error"])
        self.assertIn("the picture on the screen is not affected", body["error"])
        for doubt in ("look at the screen", "not given the player", "nothing", "yet"):
            self.assertNotIn(doubt, body["error"])
        self.assertNotIn("mpv", body["error"])

    def test_any_other_source_whose_snapshot_fails_is_still_a_fault_and_an_idle_player_still_says_nothing(self):
        self.api.ndi.current = None
        self.playing = "/var/lib/nxlx/video/a.mp4"
        st, body, _ = self.call("GET", "/api/preview.jpg", token=self.full)
        self.assertEqual((st, body["error"]), (503, "mpv: error running command"))
        self.api._preview = None
        self.api.ndi.current = {"id": "0123456789ab", "name": "x"}      # an NDI source is noted, and the player plays a clip
        st, body, _ = self.call("GET", "/api/preview.jpg", token=self.full)
        self.assertEqual(st, 503)
        self.api._preview = None
        self.playing = None
        st, body, _ = self.call("GET", "/api/preview.jpg", token=self.full)
        self.assertEqual((st, body["error"]), (409, "nothing is on the screen right now"))

    def test_the_page_shows_the_boxes_words_for_it(self):
        with open(os.path.join(os.path.dirname(ndisetup.__file__), "web", "app.js")) as f:
            js = f.read()
        self.assertIn("d.error.indexOf('NDI') >= 0", js)
        self.assertIn("'Nothing is on the screen right now.'", js)
        from mctl import api as api_mod
        self.assertIn("NDI", api_mod.NDI_NO_SNAPSHOT)


class LiveSpeedTest(ServerBase):
    """Found on the Pi 4 on 2026-10-08: with the Mix speed left at 1.86 an NDI source was played at 1.86, and mpv
    dropped some 4800 frames in five minutes. A source that arrives in real time plays at 1, whatever the Mix speed
    is; the Mix speed is kept and comes back with the next clip. The same for the capture input and for streams."""

    def setUp(self):
        super().setUp()
        self.full = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]
        self.speeds = lambda: [c[1] for c in self.player.calls if c[0] == "speed"]

    def control(self, value):
        return self.call("POST", "/api/control", {"action": "speed", "value": value}, token=self.full)

    def test_a_clip_then_a_live_source_then_a_clip(self):
        self.assertEqual(self.control(1.86)[0], 200)
        self.assertEqual(self.speeds(), [1.86])
        self.assertNotIn("speed_held", self.call("GET", "/api/status", token=self.full)[1]["player"])
        for start, name in ((lambda: self.api._started_playing(ndi=True), "ndi"), (lambda: self.api._started_playing(capture=True), "capture"),
                            (lambda: self.api._started_playing(live=True), "stream")):
            self.player.calls.clear()
            start()
            self.assertEqual(self.speeds(), [1], name)                                    # held at 1 for as long as it plays
            player = self.call("GET", "/api/status", token=self.full)[1]["player"]
            self.assertEqual((player["speed_held"], player["speed_level"]), (True, 1.86), name)
            self.api._started_playing()                                                   # the next clip
            self.assertEqual(self.speeds(), [1, 1.86], name)                              # the Mix speed is back
            self.assertNotIn("speed_held", self.call("GET", "/api/status", token=self.full)[1]["player"])
            self.api._started_playing()
            self.assertEqual(self.speeds(), [1, 1.86], name)                              # and is not sent again for every clip after

    def test_a_speed_set_while_a_live_source_plays_is_kept_for_the_next_clip_and_not_applied(self):
        self.api._started_playing(ndi=True)
        self.player.calls.clear()
        st, body, _ = self.control(0.5)
        self.assertEqual((st, body), (200, {"ok": True, "speed_held": True}))
        self.assertEqual(self.speeds(), [])                                               # the live source goes on at 1
        self.assertEqual(self.api.levels["speed"], 0.5)
        self.assertEqual(self.control(9)[0], 400)                                         # still checked
        self.api._started_playing()
        self.assertEqual(self.speeds(), [0.5])

    def test_one_live_source_after_another_stays_at_one(self):
        self.control(2)
        self.player.calls.clear()
        self.api._started_playing(ndi=True)
        self.api._started_playing(capture=True)
        self.api._started_playing(live=True)
        self.assertEqual(self.speeds(), [1, 1, 1])
        self.assertTrue(self.api._speed_held)

    def test_a_stream_is_played_at_speed_one_and_the_page_has_the_words(self):
        """The real play of a stream, not a look at the source text (review, 2026-10-08). The same for NDI is in
        test_ndi_sound.ApiSoundTest and for the capture input in test_capture.CaptureApiTest."""
        self.control(1.86)
        self.call("POST", "/api/modules/inputs-srt", {"enabled": True}, token=self.full)
        sid = self.call("POST", "/api/streams", {"action": "add", "name": "Cam", "url": "srt://10.0.0.5:9000"}, token=self.full)[1]["streams"][0]["id"]
        self.player.calls.clear()
        self.assertEqual(self.call("POST", "/api/play", {"stream": sid}, token=self.full)[0], 200)
        self.assertEqual(self.speeds(), [1])
        self.assertIs(self.api._speed_held, True)
        with open(os.path.join(os.path.dirname(ndisetup.__file__), "web", "app.js")) as f:
            js = f.read()
        self.assertIn("pl.speed_held", js)
        self.assertIn("it plays at 1.00x. This speed is kept for the next clip.", js)

    def test_a_speed_request_and_a_play_at_the_same_moment_cannot_leave_a_live_source_at_the_mix_speed(self):
        """L1. The speed request had looked ("no live source") and was about to set the player when the play came,
        held the speed at 1, and was then overwritten by the request's 1.86, with the hold still on."""
        inside, let_go, order = threading.Event(), threading.Event(), []

        def speed(value):
            if value != 1 and not inside.is_set():
                inside.set()
                let_go.wait(5)                                                            # the request, in the player, slow
            order.append(value)
        self.player.speed = speed
        request = threading.Thread(target=self.control, args=(1.86,), daemon=True)
        request.start()
        self.assertTrue(inside.wait(3))
        play = threading.Thread(target=self.api._started_playing, kwargs={"ndi": True}, daemon=True)
        play.start()
        time.sleep(0.3)                                                                  # the play, given every chance to get in between
        let_go.set()
        request.join(5)
        play.join(5)
        self.assertIs(self.api._speed_held, True)
        self.assertEqual(order[-1], 1, "the live source was left at %s with the hold on: %s" % (order[-1], order))
        self.assertEqual(self.api.levels["speed"], 1.86)

    def test_stop_ends_the_hold_and_the_mix_speed_is_the_players_again(self):
        """L2. After Stop the Mix screen went on saying a live source was playing, and a speed was stored, not set."""
        self.control(1.5)
        self.api._started_playing(ndi=True)
        self.player.calls.clear()
        self.assertEqual(self.call("POST", "/api/control", {"action": "stop"}, token=self.full)[0], 200)
        self.assertIs(self.api._speed_held, False)
        self.assertEqual(self.speeds(), [1.5])
        self.assertNotIn("speed_held", self.call("GET", "/api/status", token=self.full)[1]["player"])
        self.assertEqual(self.control(0.75)[1], {"ok": True})                             # and a speed is set, not stored
        self.assertEqual(self.speeds(), [1.5, 0.75])

    def test_a_live_source_that_ended_by_itself_ends_the_hold_at_the_next_look(self):
        """L2, the other half: a stream that ran out, a sender that went, a player that was started again. Nothing
        tells the panel; the status (asked about once a second by an open page) sees that nothing live plays."""
        self.control(1.5)
        self.player.running = True                                                       # a player that is up and plays nothing
        self.api._started_playing(live=True)
        self.player.calls.clear()
        player = self.call("GET", "/api/status", token=self.full)[1]["player"]
        self.assertIs(player.get("speed_held"), True)                                    # too soon to tell: the source may still be loading
        self.assertEqual(self.speeds(), [])
        self.api.SPEED_SETTLE = 0.0
        player = self.call("GET", "/api/status", token=self.full)[1]["player"]
        self.assertNotIn("speed_held", player)
        self.assertEqual((self.speeds(), player["speed"]), ([1.5], 1.5))
        self.assertIs(self.api._speed_held, False)
        # while the live source IS what plays, the hold stays however long it lasts
        self.call("POST", "/api/modules/inputs-srt", {"enabled": True}, token=self.full)
        url = "srt://10.0.0.5:9000"
        sid = self.call("POST", "/api/streams", {"action": "add", "name": "Cam", "url": url}, token=self.full)[1]["streams"][0]["id"]
        self.call("POST", "/api/play", {"stream": sid}, token=self.full)
        self.player.status = lambda: {"running": True, "path": url}
        self.player.calls.clear()
        self.assertIs(self.call("GET", "/api/status", token=self.full)[1]["player"].get("speed_held"), True)
        self.assertEqual(self.speeds(), [])

    def test_a_mix_speed_the_player_did_not_take_keeps_the_hold_until_it_does(self):
        """L3. The hold was cleared even when giving the Mix speed back failed."""
        from mctl.api import ApiError
        self.control(1.5)
        self.api._started_playing(ndi=True)
        real = self.api._player_call

        def gone(fn, *a):
            if a == (1.5,):
                raise ApiError(503, "player service is not running")
            return real(fn, *a)
        self.api._player_call = gone
        self.api._started_playing()                                                      # a clip, and the player would not take the speed
        self.assertIs(self.api._speed_held, True)
        self.api._player_call = real
        self.player.calls.clear()
        self.api._started_playing()                                                      # the next time it does
        self.assertIs(self.api._speed_held, False)
        self.assertEqual(self.speeds(), [1.5])

    def test_a_player_that_went_away_does_not_stop_the_play(self):
        from mctl.api import ApiError

        def gone(fn, *a):
            raise ApiError(503, "player service is not running")
        self.api._player_call = gone
        self.api._started_playing(ndi=True)                                               # no exception
        self.assertTrue(self.api._speed_held)


class HelperIdlesTest(unittest.TestCase):
    """Second review, N6: what the helper does when the library is missing or does not load decides how hard the
    unit's "start again every 2 seconds, without a limit" can bite. It stays up and says what is wrong; it does not
    end. (What does end it: the module switched off with the library loaded, on purpose; and a crash in the library.)"""

    def test_a_library_that_does_not_load_leaves_the_helper_up_and_saying_so(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        tried, ended = [], []

        def loader(path):
            tried.append(path)
            raise ndi.NdiError("the NDI runtime could not be loaded (wrong ELF class)")
        s = ndi.Service(d, os.path.join(d, "libndi.so.6"), loader=loader, log=lambda *_: None, problem=lambda path: None)
        self.addCleanup(s.close)
        s.on_unload = lambda: ended.append(True)
        for _ in range(3):
            reply = s.handle({"cmd": "configure", "on": True, "addresses": []})
            st = s.handle({"cmd": "status"})
            self.assertIn("could not be loaded", json.dumps([reply, st]))
        self.assertTrue(tried)
        self.assertEqual(ended, [])                        # nothing asked the process to end
        s.handle({"cmd": "configure", "on": False, "addresses": []})
        self.assertEqual(ended, [])                        # off without a library loaded: no clean start is needed either
        src = inspect.getsource(ndi.main)
        self.assertEqual(src.count("os._exit"), 1)         # the one way out is the on_unload above
        self.assertIn("service.on_unload = lambda: threading.Timer(0.5, os._exit, [0]).start()", src)


class Untouchable:
    """A helper's client on a box that has no helper: it must not even be asked."""

    def request(self, message, timeout=None):
        raise AssertionError("the socket of a helper that was never installed was tried")

    status = request


class PanelNotSetUpTest(unittest.TestCase):
    def test_the_panels_handle_never_tries_the_socket_and_says_how_to_set_ndi_up(self):
        i = ndi.Input(Untouchable(), "/run/nxlx-ndi/ndi.fifo", lambda: (True, ["192.168.1.20"]), log=lambda *_: None, setup=False)
        self.assertEqual(i.sync(), {"ok": False})
        st = i.status()
        self.assertEqual((st["setup"], st["helper"], st["sources"], st["playing"], st["addresses"]), (False, False, [], None, ["192.168.1.20"]))
        self.assertEqual(st["install"]["command"], 'sudo nxlx-ndi-runtime install "/path/to/NDI SDK for Linux"')
        self.assertEqual(st["runtime"], {"present": False, "loaded": False, "version": "", "problem": ""})
        with self.assertRaises(ndi.NdiError) as e:
            i.open("0123456789ab")
        self.assertEqual(str(e.exception), ndi.NOT_SET_UP)
        self.assertFalse(i.tick(lambda sid: self.fail("nothing is shown again")))
        self.assertFalse(i.stop())

    def test_a_box_that_opted_in_says_so_and_the_default_is_as_before(self):
        class Down:
            def request(self, message, timeout=None):
                raise ndi.NdiError("the NDI helper (nxlx-ndi) is not running")

            def status(self):
                return {"ok": False}
        st = ndi.Input(Down(), "x", lambda: (True, []), log=lambda *_: None).status()
        self.assertEqual((st["setup"], st["helper"]), (True, False))           # set up, and its helper is down: a different thing to say

    def test_the_panel_takes_the_mark_from_its_environment_which_only_root_sets(self):
        # The panel believes NXLX_NDI_DIR in its environment and nothing else. Two things can put it there, both
        # root's: the drop-in the opt-in writes, and /etc/nxlx/nxlx.env (the unit's EnvironmentFile, root's file).
        # Set there by hand on a box without the helper, the page says "the helper is not running": wrong words,
        # no harm, and not something the panel's own account can do.
        src = inspect.getsource(server.build)
        self.assertIn('setup=bool(env.get("NXLX_NDI_DIR"))', src)
        self.assertEqual(src.count("NXLX_NDI_DIR"), 2)      # the line and the comment that explains it
        with open(os.path.join(os.path.dirname(ndisetup.__file__), "..", "install", "nxlx-web.service")) as f:
            self.assertIn("EnvironmentFile=-/etc/nxlx/nxlx.env\n", f.read())
        with open(os.path.join(os.path.dirname(ndisetup.__file__), "..", "install", "install.sh")) as f:
            self.assertNotIn("NXLX_NDI", f.read())          # the installer never writes it into nxlx.env
        self.assertIn("Environment=NXLX_NDI_DIR=" + paths.NDI_DIR + "\n", ndisetup.WEB_TEXT)
        with open(os.path.join(os.path.dirname(ndisetup.__file__), "..", "install", "nxlx-web.service")) as f:
            self.assertNotIn("NXLX_NDI_DIR", f.read())

    def test_a_missing_socket_on_a_box_that_did_opt_in_answers_at_once(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        i = ndi.Input(ndi.Client(os.path.join(d, "missing", "ndi.sock")), os.path.join(d, "ndi.fifo"), lambda: (True, []), log=lambda *_: None)
        t = time.monotonic()
        st = i.status()
        self.assertEqual(i.sync(), {"ok": False})
        self.assertLess(time.monotonic() - t, 1.0)
        self.assertEqual((st["setup"], st["helper"]), (True, False))


class ApiNotSetUpTest(ServerBase):
    """The routes on a box where nobody ran the opt-in command: clean answers, never a 500, nothing waited for."""

    def setUp(self):
        super().setUp()
        self.full = self.call("POST", "/api/pair", {"pin": self.pin, "name": "t"})[1]["token"]
        reg, st = self.api.registry, self.settings
        self.api.ndi = ndi.Input(Untouchable(), os.path.join(self.tmp, "ndi.fifo"),
                                 lambda: (reg.enabled("inputs-ndi"), list(st.data["ndi"]["addresses"])), log=lambda *_: None, setup=False)

    def test_every_route_answers_cleanly(self):
        self.assertEqual(self.call("GET", "/api/ndi", token=self.full)[0], 409)                # the module is off, as on any box
        self.assertEqual(self.call("POST", "/api/modules/inputs-ndi", {"enabled": True}, token=self.full)[0], 200)
        t = time.monotonic()
        st, body, _ = self.call("GET", "/api/ndi", token=self.full)
        self.assertEqual((st, body["setup"], body["helper"], body["sources"]), (200, False, False, []))
        self.assertEqual(body["install"]["command"], ndi.SETUP_COMMAND)
        st, body, _ = self.call("POST", "/api/play", {"ndi": "0123456789ab"}, token=self.full)
        self.assertEqual(st, 409)
        self.assertIn("NDI is not set up on this node", body["error"])
        self.assertIn("sudo nxlx-ndi-runtime install", body["error"])
        # the addresses are plain settings: they can be filled in before the box is set up, and are kept
        st, body, _ = self.call("POST", "/api/ndi", {"action": "add_address", "address": "192.168.1.20"}, token=self.full)
        self.assertEqual((st, body["addresses"], body["setup"]), (200, ["192.168.1.20"], False))
        self.assertEqual(self.call("POST", "/api/ndi", {"action": "add_address", "address": "8.8.8.8"}, token=self.full)[0], 400)
        self.assertEqual(self.call("GET", "/api/status", token=self.full)[0], 200)
        self.assertFalse(self.api.ndi_tick())
        self.assertEqual(self.call("POST", "/api/control", {"action": "stop"}, token=self.full)[0], 200)
        self.assertEqual(self.call("POST", "/api/modules/inputs-ndi", {"enabled": False}, token=self.full)[0], 200)
        self.assertLess(time.monotonic() - t, 5.0)


class TunnelSameAsStreamsTest(SupportBase):
    """Decision of 2026-10-08: a full-access support session may change NDI settings exactly as it may
    change Streams. Nothing had to change for it; this pins that the two stay the same."""

    PAIRS = ((("GET", "/api/streams"), ("GET", "/api/ndi")), (("POST", "/api/streams"), ("POST", "/api/ndi")))

    def test_neither_is_on_the_list_of_what_support_can_never_do_and_both_ask_the_same_role(self):
        routes = self.api.routes()
        for streams, ndi_route in self.PAIRS:
            self.assertEqual(streams in sp.REMOTE_DENY, ndi_route in sp.REMOTE_DENY, ndi_route)
            self.assertEqual(streams[1].startswith(sp.REMOTE_DENY_PREFIX), ndi_route[1].startswith(sp.REMOTE_DENY_PREFIX), ndi_route)
            self.assertEqual(streams in sp.REMOTE_OPEN, ndi_route in sp.REMOTE_OPEN, ndi_route)
            if streams[0] == "POST":
                self.assertEqual(routes[streams][0], routes[ndi_route][0], ndi_route)
            else:       # D80: the list of senders is the Operator's; a Guest has no page for it (Streams kept its old "view")
                self.assertEqual((routes[streams][0], routes[ndi_route][0]), ("view", "live"))
        from mctl.api import Api
        for words in ("is_remote", "need_local", "remote"):                    # neither handler has a rule of its own for the tunnel
            self.assertEqual(words in inspect.getsource(Api.set_streams), words in inspect.getsource(Api.set_ndi), words)
            self.assertEqual(words in inspect.getsource(Api.get_streams), words in inspect.getsource(Api.get_ndi), words)

    def test_a_support_session_changes_ndi_settings_exactly_as_it_changes_streams(self):
        reg, st = self.api.registry, self.settings
        self.api.ndi = ndi.Input(Untouchable(), os.path.join(self.tmp, "ndi.fifo"),
                                 lambda: (reg.enabled("inputs-ndi"), list(st.data["ndi"]["addresses"])), log=lambda *_: None, setup=False)
        for module in ("inputs-srt", "inputs-ndi"):
            self.assertEqual(self.h("POST", "/api/modules/" + module, {"enabled": True}, self.full_dev)[0], 200)
        self.ready()
        code = self.start()[1]["code"]
        dev = self.api.support.authenticate(self.h("POST", "/api/support/login", {"code": code}, client=TUNNEL)[1]["token"])
        self.assertEqual((dev["role"], dev["remote"]), ("full", True))
        add_stream = {"action": "add", "name": "Cam", "url": "srt://192.168.1.30:9000"}
        add_address = {"action": "add_address", "address": "192.168.1.20"}
        # through the tunnel, as support: both are allowed
        got = {"streams": (self.h("GET", "/api/streams", None, dev, TUNNEL)[0], self.h("POST", "/api/streams", add_stream, dev, TUNNEL)[0]),
               "ndi": (self.h("GET", "/api/ndi", None, dev, TUNNEL)[0], self.h("POST", "/api/ndi", add_address, dev, TUNNEL)[0])}
        self.assertEqual(got, {"streams": (200, 200), "ndi": (200, 200)})
        self.assertEqual(self.settings.data["ndi"]["addresses"], ["192.168.1.20"])
        self.assertEqual(len(self.settings.data["streams"]), 1)
        # and removing again, both
        sid = self.settings.data["streams"][0]["id"]
        self.assertEqual(self.h("POST", "/api/streams", {"action": "remove", "id": sid}, dev, TUNNEL)[0], 200)
        self.assertEqual(self.h("POST", "/api/ndi", {"action": "remove_address", "address": "192.168.1.20"}, dev, TUNNEL)[0], 200)
        # a studio device's own login does not work through the tunnel, for either
        for method, path, body in (("POST", "/api/streams", add_stream), ("POST", "/api/ndi", add_address)):
            self.assertEqual(self.h(method, path, body, self.full_dev, TUNNEL)[0], 403, path)
        # a support session of a lower role is held to that role, for both alike
        low = dict(dev, role="live")
        self.assertEqual((self.h("POST", "/api/streams", add_stream, low, TUNNEL)[0], self.h("POST", "/api/ndi", add_address, low, TUNNEL)[0]), (403, 403))
        # a support session below full keeps what it had (GET /api/streams) and gains nothing new (GET /api/ndi): D80
        self.assertEqual((self.h("GET", "/api/streams", None, low, TUNNEL)[0], self.h("GET", "/api/ndi", None, low, TUNNEL)[0]), (200, 403))

    def test_where_the_sound_comes_from_and_its_delay_go_through_the_tunnel_as_the_other_ndi_settings_do(self):
        """D87's two actions, asked through the route itself (a Low of the review of #132: the first test of this read
        the handler's source text). A support session with the Owner's role sets them as it sets an address; a
        studio device's own login does not work through the tunnel; a lower role is refused."""
        reg, st = self.api.registry, self.settings
        self.api.ndi = ndi.Input(Untouchable(), os.path.join(self.tmp, "ndi.fifo"),
                                 ndi.Wanted(lambda: reg.enabled("inputs-ndi"), lambda: st.data, log=lambda *_: None), log=lambda *_: None, setup=False)
        self.assertEqual(self.h("POST", "/api/modules/inputs-ndi", {"enabled": True}, self.full_dev)[0], 200)
        self.ready()
        code = self.start()[1]["code"]
        dev = self.api.support.authenticate(self.h("POST", "/api/support/login", {"code": code}, client=TUNNEL)[1]["token"])
        self.assertEqual((dev["role"], dev["remote"]), ("full", True))
        delay, own, address = {"action": "sound_delay", "ms": 120}, {"action": "sound_from", "id": ""}, {"action": "add_address", "address": "192.168.1.20"}
        got = [self.h("POST", "/api/ndi", body, dev, TUNNEL) for body in (address, delay, own)]
        self.assertEqual([g[0] for g in got], [200, 200, 200])
        self.assertEqual(self.settings.data["ndi"], {"addresses": ["192.168.1.20"], "sound": True, "sound_delay_ms": 120})
        self.assertEqual((got[2][1]["sound"], got[2][1]["sound_from"], got[2][1]["sound_delay_ms"]), (True, "", 120))
        # a sound source is chosen from the list of what is there, through the tunnel as in the room: here there is no helper
        self.assertEqual(self.h("POST", "/api/ndi", {"action": "sound_from", "id": "0123456789ab"}, dev, TUNNEL)[0], 404)
        for body in (address, delay, own):
            self.assertEqual(self.h("POST", "/api/ndi", body, self.full_dev, TUNNEL)[0], 403, body)       # a studio login through the tunnel
            self.assertEqual(self.h("POST", "/api/ndi", body, dict(dev, role="live"), TUNNEL)[0], 403, body)   # a lower role
        self.assertEqual(self.h("POST", "/api/ndi", {"action": "sound_delay", "ms": 0}, self.full_dev)[0], 200)   # and in the room, as ever


if __name__ == "__main__":
    unittest.main()
