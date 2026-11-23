# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Static checks on the systemd unit files. Both of these bugs were found only on a real Pi 4, which is why
they are guarded here: nothing in a container starts these units."""
import glob
import os
import re
import unittest
import tests        # the run's own temp folder and the locks' checker, however this module is started (tests/__init__.py)

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def parse(path):
    keys = {}
    with open(path) as f:
        for line in f:
            m = re.match(r"^([A-Za-z]+)=(.*)$", line.strip())
            if m:
                keys.setdefault(m.group(1), []).append(m.group(2))
    return keys


NDI_UNITS = os.path.join(REPO, "mctl", "systemd")      # the NDI helper's unit travels with the program: it is written
                                                      # only on a box that opted in (mctl/ndisetup.py), never by the installer


def load_units(directory=None):
    """Every unit of the project: the installer's (install/) and, when no folder is named, the opt-in NDI helper's."""
    folders = [directory] if directory else [os.path.join(REPO, "install"), NDI_UNITS]
    return {os.path.basename(p): parse(p) for d in folders for p in glob.glob(os.path.join(d, "*.service"))}


def words(keys, *names):
    return [w for n in names for v in keys.get(n, []) for w in v.split()]


def start_order(units, implicit=False):
    """The start-order graph: edges[a] holds b when a must start before b. With `implicit`, also what systemd adds
    by itself to a service that keeps its default dependencies (after sysinit.target and basic.target), and the
    fact that sysinit.target waits for systemd-tmpfiles-setup.service, which is what creates /run/nxlx at boot."""
    edges = {}
    if implicit:
        edges.setdefault("systemd-tmpfiles-setup.service", set()).add("sysinit.target")
        edges.setdefault("sysinit.target", set()).add("basic.target")
    for name, keys in units.items():
        if implicit and keys.get("DefaultDependencies", ["yes"])[-1] != "no":
            edges.setdefault("sysinit.target", set()).add(name)
            edges.setdefault("basic.target", set()).add(name)
        for other in words(keys, "After"):
            edges.setdefault(other, set()).add(name)
        for other in words(keys, "Before"):
            edges.setdefault(name, set()).add(other)
        for target in words(keys, "WantedBy", "RequiredBy"):
            edges.setdefault(name, set()).add(target)     # a target starts after what it wants
    return edges


def starts_before(edges, first, later):
    seen, todo = set(), [first]
    while todo:
        node = todo.pop()
        if node == later:
            return True
        if node not in seen:
            seen.add(node)
            todo.extend(edges.get(node, ()))
    return False


def ordering_cycle(units, implicit=False):
    """A cycle in the start-order graph, as a list of names, or None."""
    edges = start_order(units, implicit)

    def visit(node, path):
        if node in path:
            return path[path.index(node):] + [node]
        for nxt in sorted(edges.get(node, ())):
            found = visit(nxt, path + [node])
            if found:
                return found
        return None
    for node in sorted(edges):
        found = visit(node, [])
        if found:
            return found
    return None


class UnitOrderingTest(unittest.TestCase):
    def test_no_unit_is_ordered_after_a_target_that_wants_it(self):
        # A target waits for the units it wants, so "After=multi-user.target" plus "WantedBy=multi-user.target"
        # is a cycle, and systemd then deletes one of the start jobs without any error.
        for name, keys in load_units().items():
            clash = set(words(keys, "After")) & set(words(keys, "WantedBy", "RequiredBy"))
            self.assertEqual(clash, set(), "%s is ordered after a target that pulls it in: %s" % (name, sorted(clash)))

    def test_no_ordering_cycle_between_our_units(self):
        self.assertIsNone(ordering_cycle(load_units()))

    def test_no_cycle_with_what_systemd_adds_by_itself_and_the_run_folder_is_made_first(self):
        units = load_units()
        self.assertIsNone(ordering_cycle(units, implicit=True))
        edges = start_order(units, implicit=True)
        for name, keys in units.items():
            if any(d.startswith("pvj/") for d in words(keys, "RuntimeDirectory")):
                self.assertNotIn("DefaultDependencies", keys, name)
                self.assertTrue(starts_before(edges, "systemd-tmpfiles-setup.service", name), name)
                self.assertFalse(starts_before(edges, name, "sysinit.target"), name)

    def test_the_services_start_in_any_order(self):
        # No service needs another to be there: a missing peer is "not running" to the code (tests/test_paths.py,
        # tests/test_player.py), never a failed start. The one ordering between our units is the panel after the
        # player, and that is a wish (Wants), not a requirement.
        units = load_units()
        ours = set(units)
        for name, keys in units.items():
            self.assertEqual(set(words(keys, "Requires", "BindsTo", "PartOf", "Requisite")) & ours, set(), name)
            before = set(words(keys, "Before")) & ours
            if name == "nxlx-kept.service":
                # The one ordered unit (D148): the kept settings folder mounts over the folders the others write, so it must
                # be there first. It only mounts, needs no peer, and nothing is ordered after it by a Requires.
                self.assertEqual(before, ours & {"nxlx-player.service", "nxlx-web.service", "nxlx-netd.service",
                                                 "nxlx-sysd.service", "nxlx-supportd.service"}, name)
            else:
                self.assertEqual(before, set(), name)
            after = set(words(keys, "After")) & ours
            self.assertEqual(after, {"nxlx-player.service"} if name == "nxlx-web.service" else set(), name)

    def test_the_check_would_have_caught_the_old_player_unit(self):
        old = {"nxlx-player.service": {"After": ["multi-user.target systemd-udev-settle.service"], "WantedBy": ["multi-user.target"]},
               "nxlx-web.service": {"After": ["network.target nxlx-player.service"], "WantedBy": ["multi-user.target"]}}
        self.assertIsNotNone(ordering_cycle(old))


class PlayerUnitTest(unittest.TestCase):
    def test_player_unit_has_no_shell_hook_for_the_socket(self):
        # The socket is opened up by `nxlx-player serve` (tests/test_player.py). A unit hook ran before mpv had made
        # its new socket and changed the stale one, so it did nothing (found on a real Pi 4).
        self.assertNotIn("ExecStartPost", load_units()["nxlx-player.service"])

    def test_player_runs_in_the_shared_group_so_the_panel_can_reach_the_socket(self):
        self.assertEqual(load_units()["nxlx-player.service"]["Group"], ["nxlx-svc"])
        self.assertEqual(load_units()["nxlx-web.service"]["Group"], ["nxlx-svc"])

    def test_player_may_ask_for_real_time_priority_1_and_has_no_capability_for_it(self):
        # mctl-render's render thread asks for SCHED_RR 1 (render/src/main.c). The resource limit alone lets an
        # unprivileged account do that, so the unit grows no capability, and no other unit gets the limit.
        player = load_units()["nxlx-player.service"]
        self.assertEqual(player["LimitRTPRIO"], ["1"])
        for key in ("AmbientCapabilities", "CapabilityBoundingSet", "CapabilityAmbient", "LimitRTTIME", "CPUSchedulingPolicy",
                    "CPUSchedulingPriority", "RestrictRealtime"):
            self.assertNotIn(key, player, key)
        for name, keys in load_units().items():
            if name != "nxlx-player.service":
                self.assertNotIn("LimitRTPRIO", keys, name)
                self.assertNotIn("CAP_SYS_NICE", " ".join(words(keys, "AmbientCapabilities", "CapabilityBoundingSet")), name)


def runtime_folders(units):
    """{folder name under /run: {(unit, user, mode, preserve)}} for every RuntimeDirectory= in the units."""
    out = {}
    for name, keys in units.items():
        for d in words(keys, "RuntimeDirectory"):
            out.setdefault(d.split(":")[0].strip("/"), set()).add(
                (name, keys.get("User", ["root"])[-1], keys.get("RuntimeDirectoryMode", ["0755"])[-1],
                 keys.get("RuntimeDirectoryPreserve", ["no"])[-1]))
    return out


def runtime_folder_faults(units):
    """What is wrong with the units' runtime folders, as a list of sentences (empty when all is well).

    systemd gives a RuntimeDirectory, and everything in it, to the User= and Group= of the unit that is starting
    whenever the folder's owner or group differs (systemd.exec(5), src/core/execute.c: path_chown_recursive), so a
    folder named by units of different users belongs to whichever started last. The parent of a nested folder is
    only created when missing (root:root 0755) and is otherwise left alone, so it stays root's exactly as long as
    no unit names it as its own RuntimeDirectory."""
    faults = []
    folders = runtime_folders(units)
    for d, users in sorted(folders.items()):
        owners = {(u, keys_user) for u, keys_user, _mode, _keep in users}
        if len({user for _unit, user in owners}) > 1:
            faults.append("%s is the RuntimeDirectory of units with different users: %s" % (d, sorted(owners)))
        groups = {tuple(units[u].get("Group", [""])) for u, _user, _mode, _keep in users}
        if len(groups) > 1:
            faults.append("%s is the RuntimeDirectory of units with different groups" % d)
        if len({(mode, keep) for _unit, _user, mode, keep in users}) > 1:
            faults.append("%s has different modes or lifetimes in different units" % d)
        for _unit, _user, mode, _keep in users:
            if int(mode, 8) & 0o022:
                faults.append("%s is writable by its group or by everybody (%s)" % (d, mode))
        for other in folders:
            if other != d and other.startswith(d + "/"):
                faults.append("%s is a unit's own folder and the parent of %s" % (d, other))
    return faults


class RuntimeFolderTest(unittest.TestCase):
    """Each service has a runtime folder nobody else can take (D45; found on a real Pi 4, 2026-10-04)."""

    def setUp(self):
        from mctl import paths
        self.paths, self.units = paths, load_units()

    def env(self, unit):
        return dict(w.split("=", 1) for w in words(self.units[unit], "Environment"))

    def test_no_folder_is_shared_between_users_or_writable_by_a_group_or_is_another_folders_parent(self):
        self.assertEqual(runtime_folder_faults(self.units), [])

    def test_the_check_would_have_caught_the_old_units(self):
        shared = {"RuntimeDirectory": ["nxlx"], "RuntimeDirectoryMode": ["0770"], "RuntimeDirectoryPreserve": ["yes"]}
        old = {"nxlx-player.service": dict(shared, User=["gigbox"], Group=["nxlx-svc"]),
               "nxlx-web.service": dict(shared, User=["nxlx-web"], Group=["nxlx-svc"]),
               "nxlx-netd.service": dict(shared, User=["root"], Group=["nxlx-svc"])}
        faults = "\n".join(runtime_folder_faults(old))
        self.assertIn("different users", faults)
        self.assertIn("writable by its group", faults)
        nested = {"a.service": {"RuntimeDirectory": ["nxlx"], "User": ["nxlx-web"]},
                  "b.service": {"RuntimeDirectory": ["nxlx/netd"], "User": ["root"]}}
        self.assertIn("the parent of nxlx/netd", "\n".join(runtime_folder_faults(nested)))

    def test_the_parent_is_no_units_own_folder_so_it_stays_roots(self):
        folders = runtime_folders(self.units)
        parent = self.paths.RUN[len("/run/"):]
        self.assertEqual(parent, "nxlx")
        self.assertNotIn(parent, folders)
        self.assertEqual(sorted(d for d in folders if d.startswith(parent + "/")), ["nxlx/netd", "nxlx/player", "nxlx/web"])
        # and nothing gives a service write access to the parent through the sandbox either
        for name, keys in self.units.items():
            self.assertNotIn(self.paths.RUN, [p.lstrip("-+") for p in words(keys, "ReadWritePaths", "BindPaths")], name)

    def test_each_folder_has_one_owner_and_the_mode_the_code_expects(self):
        p = self.paths
        want = {"nxlx/player": ("nxlx-player.service", "@NXLX_USER@", "0750", "no"),
                "nxlx/web": ("nxlx-web.service", "nxlx-web", "0750", "yes"),
                "nxlx/netd": ("nxlx-netd.service", "root", "0750", "no"),
                "nxlx-sysd": ("nxlx-sysd.service", "root", "0750", "no"),
                "nxlx-supportd": ("nxlx-supportd.service", "root", "0750", "no")}
        folders = runtime_folders(self.units)
        for d, owner in want.items():
            self.assertEqual(folders[d], {owner}, d)
            self.assertEqual(self.units[owner[0]]["Group"], ["nxlx-svc"], d)      # the panel reaches each through group nxlx-svc
        self.assertEqual({user for _u, user, _m, _k in folders["nxlx-update"]}, {"root"})
        # the NDI helper's folder is the one that is NOT reached through group nxlx-svc (D62)
        self.assertEqual(folders["nxlx-ndi"], {("nxlx-ndi.service", "nxlx-ndi", "0750", "no")})
        self.assertEqual("/run/nxlx-ndi", p.NDI_DIR)
        # and the NDI discovery server's supervisor has a folder and an account of its own (D85)
        self.assertEqual(folders["nxlx-ndisc"], {("nxlx-ndi-discovery.service", "nxlx-ndisc", "0750", "no")})
        self.assertEqual("/run/nxlx-ndisc", p.NDISC_DIR)
        # and the sound analysis has its own folder and account, reached through group audio, never nxlx-svc (D96)
        self.assertEqual(folders["nxlx-sound"], {("nxlx-sound.service", "nxlx-sound", "0750", "no")})
        self.assertEqual(self.units["nxlx-sound.service"]["Group"], ["audio"])
        self.assertEqual("/run/nxlx-sound", p.SOUND_DIR)
        # and the Ableton Link follower too, in a group of its own that only the panel joins (D117)
        self.assertEqual(folders["nxlx-link"], {("nxlx-link.service", "nxlx-link", "0750", "no")})
        self.assertEqual(self.units["nxlx-link.service"]["Group"], ["nxlx-link"])
        self.assertEqual("/run/nxlx-link", p.LINK_DIR)
        self.assertEqual(set(folders), set(want) | {"nxlx-update", "nxlx-ndi", "nxlx-ndisc", "nxlx-sound", "nxlx-link"})
        self.assertEqual(["/run/" + d for d in want], [p.PLAYER_DIR, p.WEB_DIR, p.NETD_DIR, p.SYSD_DIR, p.SUPPORTD_DIR])
        self.assertEqual("/run/nxlx-update", p.UPDATE_DIR)

    def test_every_unit_is_told_its_own_folder_and_the_panel_where_its_peers_are(self):
        p = self.paths
        self.assertEqual(self.env("nxlx-player.service")["NXLX_RUNTIME_DIR"], p.PLAYER_DIR)
        self.assertEqual(self.env("nxlx-netd.service")["NXLX_RUNTIME_DIR"], p.NETD_DIR)
        web = self.env("nxlx-web.service")
        self.assertEqual((web["NXLX_RUNTIME_DIR"], web["NXLX_PLAYER_DIR"], web["NXLX_NETD_DIR"]), (p.WEB_DIR, p.PLAYER_DIR, p.NETD_DIR))
        self.assertEqual(p.player_socket(web), p.player_socket(self.env("nxlx-player.service")))
        self.assertEqual(p.netd_socket(web), p.netd_socket(self.env("nxlx-netd.service")))
        self.assertEqual(self.env("nxlx-sysd.service")["NXLX_SYSD_DIR"], p.SYSD_DIR)
        self.assertEqual(self.env("nxlx-supportd.service")["NXLX_SUPPORTD_DIR"], p.SUPPORTD_DIR)
        for unit in ("nxlx-update-usb@.service", "nxlx-update-inbox@.service", "nxlx-update-rollback@.service"):
            self.assertIn("--result " + p.UPDATE_RESULT, " ".join(self.units[unit]["ExecStart"]))
        # a version from before D45 that an update rolled back to keeps working in its own folder: for those the
        # only name is NXLX_RUNTIME_DIR, and it must never point a service at a folder it cannot write
        for unit, own in (("nxlx-player.service", "nxlx/player"), ("nxlx-web.service", "nxlx/web"), ("nxlx-netd.service", "nxlx/netd")):
            self.assertEqual(self.env(unit)["NXLX_RUNTIME_DIR"], "/run/" + self.units[unit]["RuntimeDirectory"][0])
            self.assertEqual(self.units[unit]["RuntimeDirectory"], [own])

    def test_a_sandboxed_service_may_write_its_own_folder_and_no_other_runtime_folder(self):
        for unit, own in (("nxlx-web.service", self.paths.WEB_DIR), ("nxlx-netd.service", self.paths.NETD_DIR),
                          ("nxlx-sysd.service", self.paths.SYSD_DIR), ("nxlx-supportd.service", self.paths.SUPPORTD_DIR)):
            self.assertEqual(self.units[unit]["ProtectSystem"], ["strict"], unit)
            run = [w.lstrip("-+") for w in words(self.units[unit], "ReadWritePaths") if w.lstrip("-+").startswith("/run")]
            self.assertEqual(run, [own], unit)

    def test_tmpfiles_keeps_the_parent_with_root_and_the_links_for_an_older_panel_in_the_panels_folder(self):
        p = self.paths
        with open(os.path.join(REPO, "install", "nxlx-tmpfiles.conf")) as f:
            lines = [ln.split() for ln in f if ln.strip() and not ln.startswith("#")]
        self.assertEqual(lines[0], ["d", p.RUN, "0755", "root", "root", "-"])
        self.assertEqual(lines[1], ["f", p.RUN + "/.d45", "0644", "root", "root", "-"])     # the installer's "done"
        self.assertEqual(lines[2], ["d", p.WEB_DIR, "0750", "nxlx-web", "nxlx-svc", "-"])
        # inside the panel's folder root makes links only, and sets no owner or mode there
        for ln in lines[3:]:
            self.assertEqual((ln[0], ln[2:5]), ("L+", ["-", "-", "-"]), ln)
        links = {ln[1]: ln[-1] for ln in lines if ln[0] == "L+"}
        self.assertEqual(links, {p.WEB_DIR + "/player.sock": p.PLAYER_DIR + "/" + p.PLAYER_SOCKET,
                                 p.WEB_DIR + "/netd.sock": p.NETD_DIR + "/" + p.NETD_SOCKET})
        self.assertEqual(len(lines), 5)
        for ln in lines:                                   # nothing outside the parent and the panel's own folder
            self.assertTrue(ln[1] in (p.RUN, p.RUN + "/.d45") or ln[1].startswith(p.WEB_DIR), ln)

    def installer(self):
        with open(os.path.join(REPO, "install", "install.sh")) as f:
            return f.read()

    @staticmethod
    def function(sh, name):
        start = sh.index(name + "() {")
        return sh[start:sh.index("\n}\n", start)]

    def test_the_installer_stops_the_services_then_reloads_then_takes_the_folder_back_then_restarts(self):
        sh = self.installer()
        real = sh[sh.index('[ -d /run/systemd/system ]; then\n\tprepare_run_folder'):]
        order = [real.index(x) for x in ("prepare_run_folder", "systemctl daemon-reload", "fix_run_folder",
                                         "systemctl restart nxlx-player.service")]
        # before the reload a player that restarts by itself runs its old unit and takes the folder back; between
        # the reload and the emptying a restart would let systemd chown a name planted as /run/nxlx/player
        self.assertEqual(order, sorted(order))
        prepare = self.function(sh, "prepare_run_folder")
        self.assertIn('systemctl stop "${RUN_UNITS[@]}"', prepare)
        self.assertLess(prepare.index("is-active"), prepare.index("systemctl stop"))
        self.assertIn("RUN_UNITS=(nxlx-player.service nxlx-web.service nxlx-netd.service)", sh)
        self.assertNotIn("systemctl start", sh[:sh.index("fix_run_folder\n\tif systemctl restart systemd-journald")])
        body = self.function(sh, "fix_run_folder")
        steps = [body.index(x) for x in ("chown root:root", "chmod 0755", 'rm -f "$RUN_MARK"', "-mindepth 1 -delete || die",
                                         "systemd-tmpfiles --create")]
        self.assertEqual(steps, sorted(steps))     # take it, forget "done", empty it or stop, and only then "done"
        # an update from the panel installs with --no-start and restarts only the player and the panel
        self.assertIn("systemctl try-restart nxlx-netd.service", sh)
        self.assertIn('systemctl start "${RUN_WAS_ACTIVE[@]}"', sh)
        self.assertIn('"$TMPFILES"', sh[sh.index("uninstall() {"):sh.index("if [ \"$UNINSTALL\" = 1 ]")])

    def test_root_never_writes_chowns_or_chmods_a_name_inside_a_folder_an_account_owns(self):
        # Found by the review: the installer wrote a note into /run/nxlx/web as root, and a link planted there by
        # the panel's account sent the write, the chown and the chmod anywhere. In these functions root may only
        # chown and chmod /run/nxlx itself, remove names, and let tmpfiles write the marker in /run/nxlx.
        sh = self.installer()
        for name in ("run_folder_is_sound", "prepare_run_folder", "fix_run_folder"):
            body = "\n".join(ln.split("  #")[0] for ln in self.function(sh, name).splitlines() if not ln.lstrip().startswith("#"))
            for ln in body.splitlines():
                if re.search(r"\b(chown|chmod|install|cp|mv|ln|mkdir|touch|tee|printf|echo|cat)\b", ln) or re.search(r"(?<![<0-9])>", ln):
                    if ln.strip().startswith("log ") or "|| die" in ln or "|| log" in ln:
                        continue
                    targets = re.findall(r'"(\$[A-Z_]+[^"]*)"', ln)
                    self.assertTrue(targets, ln)
                    for t in targets:
                        self.assertIn(t, ("$RUN_DIR", "$RUN_MARK", "${RUN_UNITS[@]}", "$REAL", "$RUN_EMPTY"), ln)
            for word in ("/web", "/player", "/netd", "undervoltage", "nxlx-web:nxlx-svc"):
                self.assertNotIn(word, body.replace('web) want="nxlx-web:nxlx-svc 750"', ""), "%s in %s" % (word, name))
        self.assertNotIn("undervoltage", sh)
        # the marker is in the folder that is root's, never in a service's
        self.assertIn('RUN_MARK="$RUN_DIR/.d45"', sh)
        self.assertIn('RUN_DIR="$ROOT/run/nxlx"', sh)

    def test_the_pin_command_reads_where_the_panel_writes(self):
        with open(os.path.join(REPO, "bin", "nxlx-pin")) as f:
            self.assertIn('f="${NXLX_RUNTIME_DIR:-%s}/%s"' % (self.paths.WEB_DIR, self.paths.PIN), f.read())

    def test_no_code_names_a_runtime_path_outside_the_paths_module(self):
        for path in glob.glob(os.path.join(REPO, "mctl", "*.py")):
            if os.path.basename(path) == "paths.py":
                continue
            with open(path) as f:
                code = [ln.split("#")[0] for ln in f if not ln.lstrip().startswith("#")]
            for ln in code:
                if '"""' in ln:
                    continue
                self.assertNotRegex(ln, r"""["']/run/nxlx""", "%s: %s" % (os.path.basename(path), ln.strip()))

    def test_every_runtime_path_in_bin_and_install_is_one_the_paths_module_knows(self):
        # Shell and unit files cannot import mctl/paths.py, so every /run/nxlx... they name must be one of its paths.
        p = self.paths
        known = {p.RUN, p.RUN + "/.d45", p.PLAYER_DIR, p.WEB_DIR, p.NETD_DIR, p.SYSD_DIR, p.SUPPORTD_DIR, p.UPDATE_DIR, p.NDI_PIPE_DIR, p.NDI_PIPE_DIR + "/" + p.NDI_FIFO,
                 p.UPDATE_RESULT, p.WEB_DIR + "/" + p.PIN, p.WEB_DIR + "/player.sock", p.WEB_DIR + "/netd.sock",
                 p.KEPT_STATUS, p.PLAYER_DIR + "/" + p.PLAYER_SOCKET, p.NETD_DIR + "/" + p.NETD_SOCKET, p.NETD_DIR + "/<name>",
                 p.RUN + "/<name>", p.NDI_DIR, p.NDI_CONFIG_DIR, p.NDISC_DIR, p.SOUND_DIR, p.LINK_DIR, p.RASTER_SOCKET}
        files = glob.glob(os.path.join(REPO, "bin", "*")) + glob.glob(os.path.join(REPO, "install", "*")) + glob.glob(os.path.join(NDI_UNITS, "*"))
        seen = set()
        for path in files:
            if path.endswith(".md") or not os.path.isfile(path):
                continue    # a folder such as bin/__pycache__ (a test that loads a program writes one)
            with open(path) as f:
                for found in re.findall(r"/run/nxlx[A-Za-z0-9_./<>-]*", f.read()):
                    found = found.rstrip(".")
                    seen.add(found)
                    self.assertIn(found, known, "%s names %s" % (os.path.basename(path), found))
        self.assertTrue({p.PLAYER_DIR, p.WEB_DIR, p.NETD_DIR, p.SYSD_DIR, p.SUPPORTD_DIR, p.UPDATE_RESULT} <= seen)


class InstallerOwnershipTest(unittest.TestCase):
    """The player account must not be able to replace settings.json (found by the join-code review)."""

    def setUp(self):
        with open(os.path.join(REPO, "install", "install.sh")) as f:
            self.sh = f.read()

    def test_the_player_gets_its_own_home_and_old_installs_are_moved_without_moving_files(self):
        self.assertIn("--home-dir /var/lib/nxlx-player", self.sh)
        self.assertNotIn("--home-dir /var/lib/nxlx ", self.sh)
        self.assertRegex(self.sh, r"usermod -d /var/lib/nxlx-player")
        self.assertNotRegex(self.sh, r"usermod[^\n]*\s-m\b")                     # -m would move settings and media

    def test_the_player_is_stopped_before_its_home_is_changed(self):
        # usermod fails while the account has a running process, and the installer stops at the first error
        stop = self.sh.index("systemctl stop nxlx-player.service")
        change = self.sh.index("usermod -d /var/lib/nxlx-player")
        self.assertLess(stop, change)

    def test_the_state_folder_belongs_to_the_web_user_and_is_not_group_writable(self):
        # J-175: nxlx_state_fix sets the folder up and is called with /var/lib/nxlx; chown -h never follows a link
        self.assertIn("nxlx_state_fix /var/lib/nxlx\n", self.sh)
        self.assertIn('chown -h nxlx-web:nxlx-svc "$sd"; chmod 2750 "$sd"', self.sh)
        self.assertNotIn("chmod 2775 /var/lib/nxlx;", self.sh)
        self.assertNotIn('chmod 2775 "$sd"', self.sh)

class SysdUnitTest(unittest.TestCase):
    def test_the_system_helper_has_no_capabilities_and_only_unix_sockets(self):
        u = load_units()["nxlx-sysd.service"]
        self.assertEqual(u["CapabilityBoundingSet"], [""])
        self.assertEqual(u["NoNewPrivileges"], ["yes"])
        self.assertEqual(words(u, "RestrictAddressFamilies"), ["AF_UNIX"])
        self.assertEqual(u["ProtectSystem"], ["strict"])
        for key, value in (("PrivateNetwork", "yes"), ("MemoryDenyWriteExecute", "yes"), ("RestrictSUIDSGID", "yes"),
                           ("RuntimeDirectory", "nxlx-sysd"), ("RuntimeDirectoryMode", "0750"), ("SystemCallFilter", "@system-service")):
            self.assertEqual(u[key], [value], key)
        self.assertNotIn("PrivateUsers", u)            # it would hide the caller's uid from the peer check
        # D133: vcgencmd get_throttled needs /dev/vcio, which a private /dev does not have: a device policy with that one entry instead
        self.assertNotIn("PrivateDevices", u)
        self.assertEqual((u["DevicePolicy"], u["DeviceAllow"]), (["closed"], ["/dev/vcio rw"]))

    def test_installer_and_image_enable_it(self):
        with open(os.path.join(REPO, "install", "install.sh")) as f:
            self.assertIn("nxlx-sysd.service", f.read())
        with open(os.path.join(REPO, "image", "stage-nxlx", "00-install-nxlx", "01-run.sh")) as f:
            self.assertIn("nxlx-sysd.service", f.read())


class SupportdUnitTest(unittest.TestCase):
    def test_the_support_helper_has_only_net_admin_and_its_own_folders(self):
        u = load_units()["nxlx-supportd.service"]
        self.assertEqual(u["CapabilityBoundingSet"], ["CAP_NET_ADMIN"])
        self.assertEqual(u["NoNewPrivileges"], ["yes"])
        self.assertEqual(sorted(words(u, "RestrictAddressFamilies")), ["AF_INET", "AF_INET6", "AF_NETLINK", "AF_UNIX"])
        for key, value in (("ProtectSystem", "strict"), ("RuntimeDirectory", "nxlx-supportd"), ("RuntimeDirectoryMode", "0750"),
                           ("StateDirectory", "nxlx-support"), ("StateDirectoryMode", "0700"), ("MemoryDenyWriteExecute", "yes"),
                           ("SystemCallFilter", "@system-service"), ("ProtectKernelModules", "yes")):
            self.assertEqual(u[key], [value], key)
        self.assertNotIn("PrivateUsers", u)            # it would hide the caller's uid from the peer check
        self.assertNotIn("PrivateNetwork", u)          # it works on the box's own network

    def test_installer_and_image_enable_it_and_load_wireguard(self):
        with open(os.path.join(REPO, "install", "install.sh")) as f:
            sh = f.read()
        self.assertIn("nxlx-supportd.service", sh)
        self.assertIn("echo wireguard >", sh)
        self.assertIn("wireguard-tools", sh)
        with open(os.path.join(REPO, "image", "stage-nxlx", "00-install-nxlx", "01-run.sh")) as f:
            self.assertIn("nxlx-supportd.service", f.read())
        with open(os.path.join(REPO, "image", "stage-nxlx", "00-install-nxlx", "00-packages-nr")) as f:
            self.assertEqual({"wireguard-tools", "nftables"} - set(f.read().split()), set())


class WebUnitCaptureTest(unittest.TestCase):
    def test_the_panel_may_read_capture_devices_and_only_those_besides_alsa(self):
        web = load_units()["nxlx-web.service"]
        self.assertIn("video", words(web, "SupplementaryGroups"))
        self.assertIn("char-video4linux rw", web["DeviceAllow"])
        self.assertEqual(web["DevicePolicy"], ["closed"])


class WebUnitLightsTest(unittest.TestCase):
    """D53: the panel may write to ALSA devices, for a known controller's lights. That one word changed; this pins
    the whole device policy and the rest of the sandbox, so nothing else widens with it or after it."""

    def test_the_device_policy_is_exactly_this(self):
        web = load_units()["nxlx-web.service"]
        self.assertEqual(web["DevicePolicy"], ["closed"])
        self.assertEqual(web["DeviceAllow"], ["/dev/null rw", "/dev/zero rw", "/dev/full rw", "/dev/random r", "/dev/urandom r",
                                              "char-alsa rw", "char-video4linux rw"])
        self.assertNotIn("PrivateDevices", web)             # it would hide /dev/snd; the policy above stands in for it

    def test_nothing_else_in_the_sandbox_widened(self):
        web = load_units()["nxlx-web.service"]
        self.assertEqual((web["User"], web["Group"], words(web, "SupplementaryGroups")), (["nxlx-web"], ["nxlx-svc"], ["audio", "video"]))
        self.assertEqual(web["CapabilityBoundingSet"], ["CAP_NET_BIND_SERVICE"])
        self.assertEqual(web["AmbientCapabilities"], ["CAP_NET_BIND_SERVICE"])
        self.assertEqual(sorted(words(web, "RestrictAddressFamilies")), ["AF_INET", "AF_INET6", "AF_NETLINK", "AF_UNIX"])
        # /media/nxlx-clips (D143): the clips folder of the node's own clip stick is bound there, nothing else of any stick;
        # a binding already there when the service starts would be read-only inside its namespace without this.
        self.assertEqual(words(web, "ReadWritePaths"), ["/var/lib/nxlx", "/run/nxlx/web", "-/media/nxlx-clips"])
        for key, value in (("NoNewPrivileges", "yes"), ("ProtectSystem", "strict"), ("ProtectHome", "yes"), ("PrivateTmp", "yes"),
                           ("ProtectKernelTunables", "yes"), ("ProtectKernelModules", "yes"), ("ProtectControlGroups", "yes"),
                           ("RestrictNamespaces", "yes"), ("LockPersonality", "yes"), ("SystemCallArchitectures", "native"), ("UMask", "0007")):
            self.assertEqual(web[key], [value], key)

    def test_no_other_unit_was_given_alsa_devices_for_writing(self):
        for name, keys in load_units().items():
            # the player plays sound; it has no device policy of this kind. The sound analysis (D96) reads a capture
            # device through alsa-lib, which opens it read-write; its own test pins the rest of its sandbox.
            if name not in ("nxlx-web.service", "nxlx-player.service", "nxlx-sound.service"):
                self.assertFalse([v for v in keys.get("DeviceAllow", []) if "alsa" in v], name)

    def test_the_check_after_the_open_refuses_what_is_not_an_alsa_device_and_leaks_no_handle(self):
        # L5 of the review. The path's shape is checked first, so to reach the check that comes after the open the
        # shape is loosened here: a regular file, a FIFO with a reader, /dev/null (a character device, of another
        # major number) and a link are each refused, and none leaves a handle open
        import tempfile
        from unittest import mock
        from mctl import midi
        tmp = tempfile.mkdtemp()
        plain, fifo, link = os.path.join(tmp, "file"), os.path.join(tmp, "fifo"), os.path.join(tmp, "link")
        open(plain, "w").close()
        os.mkfifo(fifo)
        reader = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)                 # so the open for writing succeeds and the check decides
        os.symlink("/dev/null", link)

        def handles():
            return len(os.listdir("/dev/fd"))
        try:
            with mock.patch.object(midi, "DEVICE_PATH", re.compile(r".+")):
                before = handles()
                for path in (plain, fifo, "/dev/null", link, os.path.join(tmp, "missing")):
                    with self.assertRaises(OSError, msg=path):
                        midi.LightWriter._open_device(path)
                    self.assertEqual(handles(), before, path)
                with open(plain, "rb") as f:
                    self.assertEqual(f.read(), b"")                         # and nothing was written to anything
        finally:
            os.close(reader)
        self.assertNotEqual(os.major(os.stat("/dev/null").st_rdev), midi.ALSA_MAJOR)

    def test_the_program_opens_only_a_midi_node_by_the_shape_of_its_path(self):
        # what the unit cannot say, the code does: the one place that opens a device for writing checks the path's
        # shape, refuses links, and wants a character device with ALSA's major number
        from mctl import midi
        self.assertEqual(midi.ALSA_MAJOR, 116)
        for path in ("/dev/snd/pcmC0D0p", "/dev/snd/controlC0", "/dev/snd/seq", "/dev/snd/timer", "/dev/snd/midiC0D0/../pcmC0D0p",
                     "/dev/snd/midiC0D0\n", "/dev/null", "midiC0D0", 7, None):
            with self.assertRaises(OSError, msg=path):
                midi.LightWriter._open_device(path)
        with open(midi.__file__) as f:
            source = f.read()
        self.assertEqual(source.count("os.O_WRONLY"), 1)     # one place opens for writing
        self.assertEqual(source.count("LightWriter("), 1)    # and one place makes a writer: MidiHub._lights_tick, for a controller whose
        tick = source[source.index("    def _lights_tick"):source.index("    def _lights_loop")]      # profile has lights and is certainly that controller
        self.assertIn('profile["lights"]', tick)
        self.assertIn("self._sure_of(path, src, profile, now)", tick)
        self.assertLess(tick.index("self._sure_of("), tick.index("LightWriter("))        # (tests/test_lights.py runs both conditions)
        self.assertNotIn("O_RDWR", source)


class WebUnitTest(unittest.TestCase):
    def test_the_panel_may_read_the_boxs_addresses(self):
        # `ip -j addr` needs a netlink socket; the sandbox refused it and the Network card showed no addresses on a Pi 4
        families = words(load_units()["nxlx-web.service"], "RestrictAddressFamilies")
        self.assertIn("AF_NETLINK", families)
        self.assertNotIn("AF_PACKET", families)


class NetdUnitTest(unittest.TestCase):
    def test_the_network_helper_may_write_where_it_puts_wi_fi_profiles(self):
        # found by review: ProtectSystem=strict made /etc read-only, so every Wi-Fi join would have failed
        from mctl import netcfg
        keys = load_units()["nxlx-netd.service"]
        self.assertEqual(keys["ProtectSystem"], ["strict"])
        paths = [p.lstrip("-") for p in words(keys, "ReadWritePaths")]
        self.assertIn(netcfg.KEYFILE_DIR, paths)
        self.assertEqual(sorted(paths), sorted(["/run/nxlx/netd", "/var/lib/nxlx-netd", netcfg.KEYFILE_DIR]))

    def test_the_network_helper_may_read_the_boxs_addresses(self):
        families = words(load_units()["nxlx-netd.service"], "RestrictAddressFamilies")
        self.assertEqual(sorted(families), ["AF_NETLINK", "AF_UNIX"])


if __name__ == "__main__":
    unittest.main()


class NdiUnitTest(unittest.TestCase):
    """D62: the one process that loads a closed-source library reading the network. Every line of its sandbox is
    pinned, and so is what it must never be given. It ran once on a Pi 4 with the real library (2026-10-08); the
    lines were not tried one by one there."""

    def setUp(self):
        from mctl import ndisetup
        self.setup = ndisetup
        self.units = load_units()
        self.ndi = self.units["nxlx-ndi.service"]
        with open(os.path.join(REPO, "install", "install.sh")) as f:
            self.sh = f.read()
        with open(os.path.join(REPO, "mctl", "ndisetup.py")) as f:
            self.py = f.read()
        self.dropins = {}
        for name, text in (("nxlx-web.service", ndisetup.WEB_TEXT), ("nxlx-player.service", ndisetup.PLAYER_TEXT)):
            keys = {}
            for line in text.splitlines():
                m = re.match(r"^([A-Za-z]+)=(.*)$", line.strip())
                if m:
                    keys.setdefault(m.group(1), []).append(m.group(2))
            self.dropins[name] = keys

    def test_its_own_account_and_group_and_never_the_groups_that_reach_the_player_the_screen_or_sound(self):
        self.assertEqual((self.ndi["User"], self.ndi["Group"]), (["nxlx-ndi"], ["nxlx-ndi"]))
        self.assertNotIn("SupplementaryGroups", self.ndi)
        # the account is made by the opt-in command only (mctl/ndisetup.py), with these flags, and never by the installer
        self.assertIn('["useradd", "--system", "--no-create-home", "--shell", "/usr/sbin/nologin", "--gid", GROUP, ACCOUNT]', self.py)
        self.assertEqual((self.setup.ACCOUNT, self.setup.GROUP), ("nxlx-ndi", "nxlx-ndi"))
        for line in self.sh.splitlines():                  # and nothing ever puts the account into another group
            if "usermod" in line:
                self.assertNotIn("nxlx-ndi", line, line)
        self.assertNotIn("usermod", self.py)
        # no other unit runs as this account or in this group as its main group
        for name, keys in self.units.items():
            if name != "nxlx-ndi.service":
                self.assertNotEqual(keys.get("User"), ["nxlx-ndi"], name)
                self.assertNotEqual(keys.get("Group"), ["nxlx-ndi"], name)

    def test_only_the_panel_and_the_player_are_let_into_its_folder_and_only_by_the_opt_in_drop_ins(self):
        # No unit as the installer writes it names the group: on a box that did not opt in the group does not exist,
        # and systemd does not start a unit that names a group the system does not have.
        self.assertEqual([n for n, k in self.units.items() if "nxlx-ndi" in words(k, "SupplementaryGroups")], [])
        for name in ("nxlx-web.service", "nxlx-player.service"):
            with open(os.path.join(REPO, "install", name)) as f:
                self.assertNotRegex(f.read(), r"nxlx-ndi|NDI", name)
        # The opt-in gives it to exactly these two, in drop-ins, where the setting adds to the unit's own list.
        self.assertEqual(sorted(self.dropins), ["nxlx-player.service", "nxlx-web.service"])
        self.assertEqual(self.dropins["nxlx-player.service"], {"SupplementaryGroups": ["nxlx-ndi"]})
        self.assertEqual(self.dropins["nxlx-web.service"], {"SupplementaryGroups": ["nxlx-ndi"], "Environment": ["NXLX_NDI_DIR=/run/nxlx-ndi", "NXLX_NDI_CONFIG_DIR=/run/nxlx-ndi-config"],
                                                           "ReadWritePaths": ["-/run/nxlx-ndi-config"]})      # the library's configuration file is the panel's to write
        for text in (self.setup.WEB_TEXT, self.setup.PLAYER_TEXT):
            self.assertEqual([line for line in text.splitlines() if line.startswith("[")], ["[Service]"])
        self.assertEqual(self.setup.WEB_DROPIN, "/etc/systemd/system/nxlx-web.service.d/50-nxlx-ndi.conf")
        self.assertEqual(self.setup.PLAYER_DROPIN, "/etc/systemd/system/nxlx-player.service.d/50-nxlx-ndi.conf")
        self.assertEqual(sorted(self.setup.RESTART), ["nxlx-player.service", "nxlx-web.service"])
        self.assertEqual((self.ndi["RuntimeDirectory"], self.ndi["RuntimeDirectoryMode"], self.ndi["UMask"]), (["nxlx-ndi"], ["0750"], ["0027"]))
        from mctl import paths
        env = dict(w.split("=", 1) for w in words(self.ndi, "Environment"))
        web = dict(w.split("=", 1) for w in words(self.dropins["nxlx-web.service"], "Environment"))
        self.assertNotIn("NXLX_NDI_DIR", " ".join(words(self.units["nxlx-web.service"], "Environment")))     # the panel's own unit does not say it
        self.assertEqual(env["NXLX_NDI_DIR"], paths.NDI_DIR)
        self.assertEqual(paths.ndi_socket(web), paths.ndi_socket(env))
        # the pipe is not in the helper's folder: root makes it once, in a folder of root's, so the helper can write it
        # and cannot replace it with a link (the review of 2026-10-11, M3)
        self.assertEqual((paths.NDI_PIPE_DIR, paths.ndi_fifo(web)), ("/run/nxlx-ndi-pipe", "/run/nxlx-ndi-pipe/" + paths.NDI_FIFO))
        self.assertEqual(paths.ndi_fifo({"NXLX_NDI_PIPE_DIR": "/x"}), "/x/" + paths.NDI_FIFO)

    def test_the_group_exists_before_any_unit_that_names_it_is_written_or_started(self):
        # systemd refuses to start a unit whose extra group does not exist: the player would stay down. In the opt-in
        # (enable) and in the installer's refresh of an opted-in box, the account comes before the files that name it.
        for fn in ("def enable(", "def refresh("):
            body = self.py[self.py.index(fn):]
            body = body[:body.index("\ndef ", 1)]
            self.assertLess(body.index("account(run=run, say=say)"), body.index("write_units("), fn)
        # and in the installer the refresh comes before systemd is told to read the units again and before any restart
        refresh = self.sh.index('"$RELEASE/bin/nxlx-ndi-runtime" refresh')
        self.assertLess(refresh, self.sh.index("\tsystemctl daemon-reload\n\tfix_run_folder"))
        self.assertLess(refresh, self.sh.index("systemctl restart nxlx-player.service"))
        self.assertLess(self.sh.index('mv -T "$ROOT$PREFIX/current.tmp"'), refresh)      # the program it runs is the one just installed

    def test_the_sandbox_is_exactly_this(self):
        n = self.ndi
        self.assertEqual(n["CapabilityBoundingSet"], [""])
        self.assertNotIn("AmbientCapabilities", n)
        for key, value in (("NoNewPrivileges", "yes"), ("ProtectSystem", "strict"), ("ProtectHome", "yes"),
                           ("PrivateDevices", "yes"), ("ProtectKernelTunables", "yes"), ("ProtectKernelModules", "yes"),
                           ("ProtectKernelLogs", "yes"), ("ProtectControlGroups", "yes"), ("ProtectClock", "yes"), ("ProtectHostname", "yes"),
                           ("RestrictNamespaces", "yes"), ("RestrictRealtime", "yes"), ("RestrictSUIDSGID", "yes"),
                           ("LockPersonality", "yes"), ("SystemCallArchitectures", "native")):
            self.assertEqual(n[key], [value], key)
        self.assertEqual(words(n, "ReadWritePaths"), ["/run/nxlx-ndi", "-/run/nxlx-ndi-pipe"])
        self.assertEqual(sorted(words(n, "RestrictAddressFamilies")), ["AF_INET", "AF_INET6", "AF_NETLINK", "AF_UNIX"])
        self.assertEqual(words(n, "InaccessiblePaths"), ["-/var/lib/nxlx", "-/etc/nxlx", "-/run/nxlx"])
        for key in ("DeviceAllow", "BindPaths", "StateDirectory", "ExecStartPre", "ExecStartPost", "EnvironmentFile"):
            self.assertNotIn(key, n, key)

    def test_a_release_without_the_helpers_program_skips_the_unit_and_does_not_fail_it_for_ever(self):
        # Review M2: Restart=always with no start limit, and a rollback to a release from before the NDI input,
        # was a failure every two seconds into the kept journal. A condition that is not met is not a failure.
        n = self.ndi
        self.assertEqual((n["Restart"], n["RestartSec"], n["StartLimitIntervalSec"]), (["always"], ["2"], ["0"]))
        self.assertEqual(n["ConditionPathExists"], ["@NXLX_DIR@/bin/nxlx-ndi"])
        self.assertEqual(n["ExecStart"], ["@NXLX_DIR@/bin/nxlx-ndi"])
        with open(os.path.join(NDI_UNITS, "nxlx-ndi.service")) as f:
            self.assertLess(f.read().index("ConditionPathExists="), self.read_service_at())

    def read_service_at(self):
        with open(os.path.join(NDI_UNITS, "nxlx-ndi.service")) as f:
            return f.read().index("[Service]")

    def test_the_installer_removes_a_helper_that_nobody_set_up(self):
        # Review L4: a unit without the mark (a setup cut short, or a box that ran this branch while the helper went
        # on every box) is disabled and removed by the next install; the mark decides, nothing else.
        block = self.sh[self.sh.index("NDI_OPTED_IN=0"):self.sh.index("# USB automount")]
        orphan = block[block.index('elif [ -e "$NDI_UNIT" ] || [ -L "$NDI_UNIT" ] || [ -e "$NDI_PLAYER_DROPIN" ] || [ -L "$NDI_PLAYER_DROPIN" ] || [ -L "$NDI_WANTS" ] || [ -e "$NDI_TMPFILES" ] || [ -L "$NDI_TMPFILES" ]; then'):]
        self.assertIn("systemctl disable --now nxlx-ndi.service", orphan)
        self.assertNotIn("userdel", orphan)
        self.assertLess(self.sh.index('elif [ -e "$NDI_UNIT" ]'), self.sh.index("\tsystemctl daemon-reload\n\tfix_run_folder"))
        # Second review, L1: under "set -e" an rm that fails (a folder in the place of the unit) ended every install
        # and every update from the panel half-way. It is said and the install goes on; so in the uninstall.
        rm = [line.strip() for line in self.sh.splitlines() if line.strip().startswith("run rm -f") and "NDI_" in line]
        self.assertEqual(len(rm), 3, rm)
        for line in rm:
            self.assertRegex(line, r' \|\| log "WARNING: could not remove', line)
        self.assertIn('run rm -f "$NDI_UNIT" "$NDI_PLAYER_DROPIN" "$NDI_TMPFILES" "$NDI_WANTS" || log', orphan)       # N3: the link "enable" made goes too, and root's pipe lines (M3)
        self.assertEqual(self.sh.count('NDI_WANTS="$ROOT/etc/systemd/system/multi-user.target.wants/nxlx-ndi.service"'), 1)
        # and the mark is asked for once more right before that rm: a setup that finished meanwhile is left alone
        again = orphan.index("if ndi_mark; then")
        self.assertLess(orphan.index("systemctl disable --now nxlx-ndi.service"), again)
        self.assertLess(again, orphan.index('run rm -f "$NDI_UNIT"'))
        self.assertIn("else\n\t\t# Never the end of an install", orphan[again:])

    def test_a_link_where_the_mark_goes_is_removed_and_said_loudly(self):
        # Second review, N2: systemd reads a drop-in through a link, so a link at the mark gave the panel the group and
        # the helper's folder on a box the installer treats as not set up. rm takes the link away, never its target.
        block = self.sh[self.sh.index("NDI_OPTED_IN=0"):self.sh.index("if ndi_mark; then\n\tNDI_OPTED_IN=1")]
        self.assertIn('if [ -L "$NDI_MARK" ]; then\n\tlog "WARNING: $NDI_MARK is a link', block)
        self.assertIn("This box is NOT set up for NDI.", block)
        self.assertIn('run rm -f "$NDI_MARK" || log "WARNING: could not remove the link', block)
        self.assertNotIn("rm -rf", block)
        self.assertNotIn("readlink", block)                # what it points to is never looked at or touched

    def test_a_dot_is_not_a_folder_name(self):
        # Second review, N4: "--prefix /opt/nxlx/./" became "/opt/nxlx/.".
        self.assertIn('[[ "$path" =~ (^|/)\\.(/|$) ]] && die "paths may not contain . components"', self.sh)
        for bad in ("/opt/nxlx/.", "/opt/./pvj", "/./opt/nxlx"):
            with self.assertRaises(self.setup.SetupError, msg=bad):
                self.setup.check_prefix(bad)
        self.assertEqual(self.setup.check_prefix("/opt/nxlx.2/x-1"), "/opt/nxlx.2/x-1")      # a dot inside a name is fine

    def test_a_helper_that_ends_is_started_again_as_written_and_why_that_was_left(self):
        # Second review, N6. What ends the helper: (1) the module switched off with the library loaded, on purpose,
        # exit 0, and it must come straight back clean (tests/test_ndi.py, OffMeansNoNdiCodeTest); (2) a crash inside
        # the library. A library that is missing or does not load ends nothing: the helper stays up and says so
        # (test_ndi_setup.HelperIdlesTest). So the 2 seconds stay; pinned, so that a change is a decision.
        n = self.ndi
        self.assertEqual((n["Restart"], n["RestartSec"], n["StartLimitIntervalSec"]), (["always"], ["2"], ["0"]))
        for key in ("RestartPreventExitStatus", "RestartForceExitStatus", "SuccessExitStatus", "RestartSteps", "RestartMaxDelaySec"):
            self.assertNotIn(key, n, key)

    def test_the_install_folder_is_written_one_way(self):
        # Review L1: "--prefix /opt/nxlx/" went into install.json as written, and the NDI setup refuses that spelling.
        self.assertIn('while [ "${#PREFIX}" -gt 1 ] && [ "${PREFIX%/}" != "$PREFIX" ]; do PREFIX="${PREFIX%/}"; done', self.sh)
        self.assertIn('case "$PREFIX" in *//*) die "--prefix must not contain //" ;; esac', self.sh)
        self.assertLess(self.sh.index('PREFIX="${PREFIX%/}"'), self.sh.index('ETC="$ROOT/etc/nxlx"'))

    def test_the_library_cannot_reach_the_internet_and_the_panel_takes_only_addresses_the_unit_allows(self):
        import ipaddress
        from mctl import ndi
        self.assertEqual(self.ndi["IPAddressDeny"], ["any"])
        allow = words(self.ndi, "IPAddressAllow")
        self.assertEqual(allow, ["link-local", "multicast", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"])      # not localhost
        nets = {ipaddress.ip_network(a) for a in allow if "/" in a} | {ipaddress.ip_network("169.254.0.0/16")}      # link-local
        self.assertEqual(set(ndi.PRIVATE_NETS), nets)

    def test_the_library_is_given_nowhere_to_write_that_lasts_and_comes_from_a_folder_that_is_roots(self):
        from mctl import ndi
        env = dict(w.split("=", 1) for w in words(self.ndi, "Environment"))
        self.assertEqual((env["HOME"], env["NDI_CONFIG_DIR"]), ("/tmp", "/run/nxlx-ndi-config"))     # the panel's to write, never the helper's (ndisetup.TMPFILES_TEXT)
        self.assertFalse(ndi.LIB_DIR.startswith(("/usr/lib", "/lib", "/usr/local/lib", "/var", "/run", "/tmp")))   # not the system path, not writable state
        self.assertNotIn("libndi", self.sh)                # the installer never fetches or copies the runtime
        self.assertNotRegex(self.sh, r"ndi\.(video|tv)|downloads\.ndi")
        self.assertNotRegex(self.py, r"libndi|ndi\.(video|tv)|downloads\.ndi|curl|wget|urllib|http")      # nor does the opt-in: it is handed the file

    def test_a_plain_install_and_the_image_set_nothing_of_ndi_up(self):
        """The owner's answer of 2026-10-08: the helper is opt-in. The installer may only act on NDI behind the mark
        that the opt-in command leaves, and the image build never opts in."""
        self.assertFalse(os.path.exists(os.path.join(REPO, "install", "nxlx-ndi.service")))     # not among the units the installer writes
        self.assertTrue(os.path.isfile(self.setup.TEMPLATE))
        self.assertEqual(os.path.dirname(self.setup.TEMPLATE), NDI_UNITS)
        # no package, account or group for NDI, and no unit written, anywhere in the installer's commands
        commands = "\n".join(line for line in self.sh.splitlines() if not line.lstrip().startswith("#"))
        for never in ("avahi", "groupadd --system nxlx-ndi", "--gid nxlx-ndi", '> "$NDI_UNIT"', '> "$NDI_MARK"', '> "$NDI_PLAYER_DROPIN"',
                      "ndisetup", 'nxlx-ndi-runtime" install', "nxlx-ndi-runtime install \""):
            self.assertNotIn(never, commands, never)
        # every line of the installer that acts on the helper is inside the uninstall or behind the mark
        # the mark is a plain file and never a link; NDI_OPTED_IN is set only right after that was asked
        self.assertIn('ndi_mark() { [ -f "$NDI_MARK" ] && [ ! -L "$NDI_MARK" ]; }', self.sh)
        self.assertEqual(self.sh.count("NDI_OPTED_IN=1"), 2)
        self.assertEqual(self.sh.count("if ndi_mark; then\n\tNDI_OPTED_IN=1") + self.sh.count("if ndi_mark; then\n\t\t# Looked at once more"), 2)
        mark = self.sh.index("if ndi_mark; then\n\tNDI_OPTED_IN=1")
        self.assertLess(self.sh.index("NDI_OPTED_IN=0"), mark)
        install = self.sh[self.sh.index('if [ "$UNINSTALL" = 1 ]'):]
        acts = [line.strip() for line in install.splitlines()
                if not line.lstrip().startswith("#") and re.search(r"systemctl [a-z-]+( --now)? nxlx-ndi(?!-discovery)|nxlx-ndi-runtime\" refresh", line)]
        self.assertEqual(len(acts), 6, acts)               # two more are in the removal of a helper without the mark (below)
        # the discovery server (D85) the same: the installer acts on it only behind ITS mark, and never sets it up
        disc = [line.strip() for line in install.splitlines()
                if not line.lstrip().startswith("#") and re.search(r"nxlx-ndi-discovery|nxlx-ndi-runtime\" server", line)]
        self.assertEqual(len(disc), 3, disc)
        self.assertIn('server refresh --root "$ROOT" --prefix "$PREFIX"', disc[0])
        self.assertEqual(self.sh.count("NDISC_SET_UP=1"), 1)
        self.assertIn('if [ -f "$NDISC_MARK" ] && [ ! -L "$NDISC_MARK" ]; then\n\tNDISC_SET_UP=1', self.sh)
        self.assertIn('if [ "$NDISC_SET_UP" = 1 ] && [ -f "$NDISC_UNIT" ]; then\n\t\tsystemctl enable nxlx-ndi-discovery.service', self.sh)
        for never in ("groupadd --system nxlx-ndisc", '> "$NDISC_UNIT"', '> "$NDISC_MARK"', 'nxlx-ndi-runtime" server install', "ndiscovery"):
            self.assertNotIn(never, commands, never)
        self.assertIn("systemctl disable --now nxlx-ndi.service", acts[1])
        self.assertIn("systemctl enable --now nxlx-ndi.service", acts[2])       # only where the mark turned up meanwhile
        del acts[1:3]
        block = install[install.index("NDI_OPTED_IN=1"):]
        self.assertIn(acts[0], block[:block.index("\nfi\n")])
        self.assertIn('refresh --root "$ROOT" --prefix "$PREFIX"', acts[0])
        guarded = install[install.index('if [ "$NDI_OPTED_IN" = 1 ] && [ -f "$NDI_UNIT" ]; then'):]
        guarded = guarded[:guarded.index("\n\tfi\n")]
        for line in acts[1:]:
            self.assertIn(line, guarded)
        # an opted-in box stays opted in and moves to the new program, also with --no-start
        self.assertIn("systemctl enable nxlx-ndi.service", guarded)
        self.assertIn("systemctl restart nxlx-ndi.service", guarded)
        self.assertIn("systemctl try-restart nxlx-ndi.service", guarded)
        # the image: exactly the services it enabled before NDI (and the sound analysis, which is on every box and
        # idle until the Owner chooses a device, D96), and no opt-in
        with open(os.path.join(REPO, "image", "stage-nxlx", "00-install-nxlx", "01-run.sh")) as f:
            image = f.read()
        self.assertNotRegex(image, r"nxlx-ndi|NDI")
        self.assertIn("systemctl enable nxlx-player.service nxlx-web.service nxlx-netd.service nxlx-sysd.service nxlx-supportd.service nxlx-sound.service nxlx-link.service nxlx-raster.socket\n", image)
        with open(os.path.join(REPO, "image", "stage-nxlx", "00-install-nxlx", "00-packages-nr")) as f:
            self.assertNotIn("avahi", f.read())
        for name in ("nxlx-ndi", "nxlx-ndi-runtime"):
            self.assertTrue(os.access(os.path.join(REPO, "bin", name), os.X_OK), name)

    def test_uninstall_takes_the_helper_and_the_drop_ins_the_mark_first(self):
        body = self.sh[self.sh.index("uninstall() {"):self.sh.index('if [ "$UNINSTALL" = 1 ]')]
        self.assertIn('run rm -f "$NDI_MARK" "$NDI_PLAYER_DROPIN" "$NDI_TMPFILES" "$NDI_UNIT" "$NDI_WANTS" "$BIN_LINKS/nxlx-ndi-runtime" || log', body)
        self.assertIn("systemctl disable --now nxlx-ndi.service", body)
        self.assertEqual(self.sh.count('NDI_MARK="$ROOT' + self.setup.WEB_DROPIN + '"'), 1)       # the installer and the opt-in agree on the three paths
        self.assertEqual(self.sh.count('NDI_PLAYER_DROPIN="$ROOT' + self.setup.PLAYER_DROPIN + '"'), 1)
        self.assertEqual(self.sh.count('NDI_UNIT="$ROOT' + self.setup.UNIT_PATH + '"'), 1)
        self.assertEqual(self.sh.count('NDI_TMPFILES="$ROOT' + self.setup.TMPFILES_PATH + '"'), 1)      # and on the fourth (M3, 2026-10-11)

    def test_no_ndi_file_is_in_the_repository(self):
        for root, _dirs, files in os.walk(REPO):
            if os.sep + "." in root[len(REPO):]:
                continue
            for n in files:
                self.assertNotRegex(n, r"(?i)libndi|Processing\.NDI|\.so(\.[0-9]+)*$", os.path.join(root, n))

    def test_what_it_can_write_and_use_is_bounded(self):
        # Review finding 10. Memory and processor have not been tried on a device. Tasks were measured by hand on
        # a Pi 4 (2026-10-12, D87): 35 with one connection, 46 to 47 with the sound source's beside it, and about
        # five threads of the helper's own; 64 left too little room, so the bound is 96 (the owner's go).
        n = self.ndi
        self.assertEqual((n["MemoryMax"], n["TasksMax"], n["CPUQuota"]), (["512M"], ["96"], ["300%"]))
        self.assertNotIn("PrivateTmp", n)                  # its folders are on the card and have no bound
        self.assertEqual(words(n, "TemporaryFileSystem"), ["/tmp:rw,nosuid,nodev,size=8M,mode=1777", "/var/tmp:rw,nosuid,nodev,size=8M,mode=1777"])
        env = dict(w.split("=", 1) for w in words(n, "Environment"))
        self.assertEqual(env["HOME"], "/tmp")              # a home in the bounded private /tmp, not in /run
        self.assertEqual(words(n, "ReadWritePaths"), ["/run/nxlx-ndi", "-/run/nxlx-ndi-pipe"])
        self.assertEqual(n["Restart"], ["always"])         # the helper ends itself when the module goes off, and comes back clean

    def test_the_system_bus_stays_reachable_and_the_unit_says_why(self):
        with open(os.path.join(NDI_UNITS, "nxlx-ndi.service")) as f:
            text = f.read()
        self.assertIn("The system bus is NOT denied, and cannot be", text)
        self.assertIn("libavahi-client", text)
        for key in ("InaccessiblePaths", "TemporaryFileSystem", "BindReadOnlyPaths"):
            self.assertFalse([w for w in words(self.ndi, key) if "dbus" in w], key)
        self.assertIn("AF_UNIX", words(self.ndi, "RestrictAddressFamilies"))

    def test_uninstall_says_what_stays_and_purge_takes_the_runtime(self):
        body = self.sh[self.sh.index("uninstall() {"):self.sh.index('if [ "$UNINSTALL" = 1 ]')]
        self.assertIn('if [ "$PURGE" = 1 ]; then run rm -rf "${ROOT}/opt/nxlx-ndi"; fi', body)
        self.assertIn("/opt/nxlx-ndi (your copy of the NDI runtime, if this box was set up for NDI) unless --purge", body)
        self.assertIn("and nxlx-ndi on a box that was set up for NDI) and the groups nxlx-svc and nxlx-ndi are left in place", body)
        self.assertNotIn("userdel", body)
