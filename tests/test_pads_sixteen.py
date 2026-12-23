# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""A bank has 16 pads (D156), and the status names the transitions and the top of the volume (D157).

What is held here: a settings file from before, with 12 pads a bank, is filled up when it is loaded, with every pad
where it was, the file from before kept as the backup, and the schema as it was; pads 13 to 16 are set and played
through the calls the first 12 use, by the same roles; a backup file from before is imported; every controller still
counts 12 pads a bank, so no mapping moved; and the release before this change (its own code, read from git) starts on
a file with 16 pads a bank, plays and edits the first 12, refuses the others by their number and loses none of them."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from mctl import autostart, boxcare, dmx, midi, osc, room, settings, transitions
from mctl.api import VOLUME_MAX
from mctl.settings import Settings
from tests.test_server import ServerBase

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
# The release before D156, by its commit (never by a branch): master at c998874, #338 merged.
BEFORE = "c998874282062ea8caeb773e0752ec1b6536eb45"
EMPTY = {"label": "", "file": ""}


def have_before():
    try:
        subprocess.run(["git", "-C", REPO, "rev-parse", "--verify", "-q", BEFORE + "^{commit}"], check=True, capture_output=True)
        return True
    except (OSError, subprocess.CalledProcessError):
        return False


def old_file(path, schema=settings.SCHEMA, per_bank=12):
    """A settings file as the release before wrote it: `per_bank` pads a bank, with a pad at both ends of bank A and
    one in bank C."""
    data = settings.default_settings()
    data["schema"] = schema
    for bank in data["pads"]["banks"]:
        bank["pads"] = [dict(EMPTY) for _ in range(per_bank)]
    data["pads"]["banks"][0]["pads"][0] = {"label": "First", "file": "a.mp4", "ending": "hold"}
    data["pads"]["banks"][0]["pads"][per_bank - 1] = {"label": "Last", "file": "b.mov", "ending": "loop"}
    data["pads"]["banks"][2]["pads"][5] = {"label": "Glow", "file": "", "shader": "nxlx-aurora.fs", "preset": "Slow"}
    with open(path, "w") as f:
        json.dump(data, f)
    return data


class FitTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.path = os.path.join(self.dir, "settings.json")

    def read(self, path=None):
        with open(path or self.path) as f:
            return json.load(f)

    def test_a_new_node_has_three_banks_of_sixteen(self):
        data = Settings(self.path).load()
        self.assertEqual(settings.PADS_PER_BANK, 16)
        self.assertEqual([len(b["pads"]) for b in data["pads"]["banks"]], [16, 16, 16])
        self.assertEqual([len(b["pads"]) for b in self.read()["pads"]["banks"]], [16, 16, 16])

    def test_a_file_of_twelve_is_filled_up_with_every_pad_where_it_was(self):
        before = old_file(self.path)
        data = Settings(self.path).load()
        self.assertEqual(data["schema"], settings.SCHEMA, "no new schema: the release before still loads the file")
        for b, bank in enumerate(data["pads"]["banks"]):
            self.assertEqual(len(bank["pads"]), 16)
            self.assertEqual(bank["pads"][:12], before["pads"]["banks"][b]["pads"], "the first 12 are untouched")
            self.assertEqual(bank["pads"][12:], [EMPTY] * 4, "pads 13 to 16 start empty")
            self.assertEqual(bank["name"], before["pads"]["banks"][b]["name"])
        self.assertEqual(self.read(), data, "the file on the disk is the filled one")
        self.assertEqual(self.read(self.path + ".bak"), before, "the file from before is kept as the backup")
        everything_else = {k: v for k, v in data.items() if k != "pads"}
        self.assertEqual(everything_else, {k: v for k, v in before.items() if k != "pads"})

    def test_a_filled_file_is_not_written_again(self):
        old_file(self.path)
        Settings(self.path).load()
        os.unlink(self.path + ".bak")
        stamp = os.stat(self.path).st_mtime_ns
        data = Settings(self.path).load()
        self.assertEqual(len(data["pads"]["banks"][0]["pads"]), 16)
        self.assertEqual(os.stat(self.path).st_mtime_ns, stamp)
        self.assertFalse(os.path.exists(self.path + ".bak"), "nothing was saved")

    def test_an_older_schema_is_migrated_and_filled_and_its_file_kept(self):
        before = old_file(self.path, schema=13)
        data = Settings(self.path).load()
        self.assertEqual(data["schema"], settings.SCHEMA)
        self.assertEqual(data["pads"]["banks"][0]["pads"][11], {"label": "Last", "file": "b.mov", "ending": "loop"})
        self.assertEqual(len(data["pads"]["banks"][0]["pads"]), 16)
        self.assertEqual(self.read(self.path + ".bak-v13"), before, "the file as it was, 12 pads a bank")

    def test_nothing_is_taken_away_and_an_odd_file_is_left_alone(self):
        data = {"pads": {"banks": [{"name": "A", "pads": [{"label": str(i), "file": ""} for i in range(20)]},
                                   {"name": "B", "pads": [{"label": "x", "file": "a.mp4"}]},
                                   {"name": "C", "pads": "none"}, "not a bank"]}}
        self.assertIs(settings.fit_pads(data), True)
        banks = data["pads"]["banks"]
        self.assertEqual([p["label"] for p in banks[0]["pads"]], [str(i) for i in range(20)], "a longer bank keeps all it has")
        self.assertEqual(banks[1]["pads"], [{"label": "x", "file": "a.mp4"}] + [EMPTY] * 15)
        self.assertEqual((banks[2]["pads"], banks[3]), ("none", "not a bank"))
        self.assertIs(settings.fit_pads(data), False, "a second look changes nothing")
        for odd in ({}, {"pads": None}, {"pads": {"banks": None}}, {"pads": []}, None):
            self.assertIs(settings.fit_pads(odd), False)
        fresh = [p for b in banks for p in (b["pads"][1:] if isinstance(b, dict) and b["name"] == "B" else [])]
        self.assertEqual(len({id(p) for p in fresh}), 15, "every new pad is an object of its own")


class SixteenTest(ServerBase):
    def setUp(self):
        super().setUp()
        self.full = self.pair()[0]

    def invite(self, role):
        return self.call("POST", "/api/devices/invite", {"name": role, "role": role}, token=self.full)[1]["token"]

    def test_pads_thirteen_to_sixteen_are_set_and_played_as_the_first_twelve(self):
        st, body, _ = self.call("GET", "/api/pads", token=self.full)
        self.assertEqual((st, [len(b["pads"]) for b in body["banks"]]), (200, [16, 16, 16]))
        for index in (12, 15):
            st, body, _ = self.call("POST", "/api/pads", {"bank": 1, "index": index, "label": "P%d" % index, "file": "a.mp4", "ending": "stop"}, token=self.full)
            self.assertEqual(st, 200, body)
            self.assertEqual(body["banks"][1]["pads"][index], {"label": "P%d" % index, "file": "a.mp4", "ending": "stop"})
        self.assertEqual(self.settings.data["pads"]["banks"][1]["pads"][15]["file"], "a.mp4")
        st, body, _ = self.call("POST", "/api/play", {"pad": [1, 15]}, token=self.full)
        self.assertEqual((st, body.get("playing")), (200, "a.mp4"), body)
        # the pad after the last, of a bank and of the banks, is no pad
        for body in ({"bank": 1, "index": 16, "file": "a.mp4"}, {"bank": 3, "index": 0, "file": "a.mp4"}, {"bank": 0, "index": -1, "file": "a.mp4"}):
            self.assertEqual(self.call("POST", "/api/pads", body, token=self.full)[0], 400, body)
        for pad in ([1, 16], [3, 0], [0, -1]):
            st, body, _ = self.call("POST", "/api/play", {"pad": pad}, token=self.full)
            self.assertEqual((st, body), (400, {"error": "no such pad"}), pad)
        st, body, _ = self.call("POST", "/api/play", {"pad": [1, 14]}, token=self.full)
        self.assertEqual((st, body), (400, {"error": "pad is empty"}))
        # a clip that is renamed takes its pad of the fourth row with it
        self.assertEqual(self.call("POST", "/api/media/rename", {"name": "a.mp4", "new": "c.mp4"}, token=self.full)[0], 200)
        self.assertEqual(self.settings.data["pads"]["banks"][1]["pads"][15]["file"], "c.mp4")

    def test_a_guest_plays_pad_sixteen_and_assigns_none_and_an_operator_assigns(self):
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 15, "label": "Last", "file": "a.mp4"}, token=self.full)[0], 200)
        guest, operator = self.invite("view"), self.invite("live")
        self.assertEqual(self.call("POST", "/api/guests", {"locked": False}, token=operator)[0], 200)
        st, body, _ = self.call("GET", "/api/pads", token=guest)
        self.assertEqual((st, len(body["banks"][0]["pads"])), (200, 16), "a Guest sees the pads")
        st, body, _ = self.call("POST", "/api/play", {"pad": [0, 15]}, token=guest)
        self.assertEqual((st, body.get("playing")), (200, "a.mp4"), body)
        before = json.dumps(self.settings.data["pads"], sort_keys=True)
        for body in ({"bank": 0, "index": 15, "label": "", "file": ""}, {"bank": 0, "index": 13, "label": "x", "file": "b.mov"},
                     {"bank": 0, "index": 0, "label": "x", "file": "b.mov"}):
            self.assertEqual(self.call("POST", "/api/pads", body, token=guest)[0], 403, body)
        self.assertEqual(json.dumps(self.settings.data["pads"], sort_keys=True), before, "a Guest changed no pad")
        self.assertEqual(self.call("POST", "/api/mix", {"transition": "cut"}, token=guest)[0], 403, "the transition is not a Guest's")
        self.assertEqual(self.call("POST", "/api/control", {"action": "volume", "value": 50}, token=guest)[0], 403, "nor the volume")
        self.assertEqual(self.call("POST", "/api/guests", {"locked": True}, token=operator)[0], 200)
        self.assertEqual(self.call("POST", "/api/play", {"pad": [0, 15]}, token=guest)[0], 403, "a locked room: a Guest watches")
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 13, "label": "Op", "file": "b.mov", "ending": "hold"}, token=operator)
        self.assertEqual((st, body["banks"][0]["pads"][13]), (200, {"label": "Op", "file": "b.mov", "ending": "hold"}))
        self.assertEqual(self.call("POST", "/api/play", {"pad": [0, 13]}, token=operator)[0], 200)
        self.assertEqual(self.call("POST", "/api/mix", {"transition": "cut", "duration": 2}, token=operator)[0], 200)
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 13, "label": "x", "file": "a.mp4"})[0], 401, "nobody without a pairing")

    def test_the_status_names_the_transitions_and_the_top_of_the_volume(self):
        guest = self.invite("view")
        for token in (self.full, guest):
            st, body, _ = self.call("GET", "/api/status", token=token)
            self.assertEqual(st, 200)
            self.assertEqual(body["mix"]["transitions"], list(transitions.NAMES))
            self.assertEqual(body["mix"]["transitions"][:2] + [body["mix"]["transitions"][2]], ["cut", "dip", "crossfade"])
            self.assertEqual(body["player"]["volume_max"], VOLUME_MAX)
        for name in transitions.NAMES:                      # every name the status gives is one POST /api/mix takes
            st, body, _ = self.call("POST", "/api/mix", {"transition": name, "duration": 1}, token=self.full)
            self.assertEqual((st, body["transition"]), (200, name))
        self.assertEqual(self.call("POST", "/api/mix", {"transition": "beat", "duration": 1}, token=self.full)[0], 400)
        self.assertEqual(self.call("POST", "/api/control", {"action": "volume", "value": VOLUME_MAX}, token=self.full)[0], 200)
        self.assertEqual(self.call("POST", "/api/control", {"action": "volume", "value": VOLUME_MAX + 1}, token=self.full)[0], 400)

    def test_a_backup_file_of_twelve_is_imported_and_one_of_sixteen(self):
        twelve = {"banks": [{"name": "Bank %s" % c, "pads": [dict(EMPTY) for _ in range(12)]} for c in "ABC"]}
        twelve["banks"][0]["pads"][11] = {"label": "Last", "file": "a.mp4", "ending": "loop"}
        clean = boxcare.check_pads(twelve, None)
        self.assertEqual([len(b["pads"]) for b in clean["banks"]], [16, 16, 16])
        self.assertEqual(clean["banks"][0]["pads"][11], {"label": "Last", "file": "a.mp4", "ending": "loop"})
        self.assertEqual(clean["banks"][0]["pads"][12:], [EMPTY] * 4)
        self.assertEqual(len(twelve["banks"][0]["pads"]), 12, "the file's own list is not changed")
        sixteen = {"banks": [{"name": b["name"], "pads": [dict(p) for p in b["pads"]]} for b in clean["banks"]]}
        sixteen["banks"][2]["pads"][15] = {"label": "Far", "file": "b.mov", "ending": "hold"}
        self.assertEqual(boxcare.check_pads(sixteen, None)["banks"][2]["pads"][15], {"label": "Far", "file": "b.mov", "ending": "hold"})
        for n in (0, 11, 13, 15, 17):
            odd = {"banks": [{"name": "Bank %s" % c, "pads": [dict(EMPTY) for _ in range(n)]} for c in "ABC"]}
            with self.assertRaises(ValueError, msg=n) as caught:
                boxcare.check_pads(odd, None)
            self.assertEqual(str(caught.exception), "a bank has 16 pads (12 in a file from an older version)")

    def test_an_export_has_twelve_pads_a_bank_while_the_new_ones_are_empty_and_sixteen_once_one_is_used(self):
        """A backup from a node with 16 a bank that uses none of pads 13 to 16 is one the release before imports; it
        comes back here with every pad where it was. Once one of them holds something, the banks are written whole."""
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 11, "label": "Last", "file": "a.mp4", "ending": "hold"}, token=self.full)[0], 200)
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 2, "index": 13, "label": "", "file": "", "ending": "stop"}, token=self.full)[0], 200)
        st, out, _ = self.call("POST", "/api/system/settings/export", {}, token=self.full)
        self.assertEqual(st, 200, out)
        banks = out["file"]["settings"]["pads"]["banks"]
        self.assertEqual([len(b["pads"]) for b in banks], [12, 12, 12], "an empty pad with an ending is still empty")
        self.assertEqual(banks[0]["pads"][11], {"label": "Last", "file": "a.mp4", "ending": "hold"})
        self.assertEqual([len(b["pads"]) for b in self.settings.data["pads"]["banks"]], [16, 16, 16], "the node keeps 16")
        clean, _notes, _pw = self.api.boxcare.check_file(json.dumps(out["file"]).encode())
        self.assertEqual([len(b["pads"]) for b in clean["pads"]["banks"]], [16, 16, 16], "and an import here fills them up")
        self.assertEqual(clean["pads"]["banks"][0]["pads"][11], {"label": "Last", "file": "a.mp4", "ending": "hold"})
        for pad in ({"label": "Fifteen", "file": "b.mov", "ending": "loop"}, {"label": "Only a label", "file": ""}):
            self.assertEqual(self.call("POST", "/api/pads", dict(pad, bank=1, index=14), token=self.full)[0], 200)
            banks = self.call("POST", "/api/system/settings/export", {}, token=self.full)[1]["file"]["settings"]["pads"]["banks"]
            self.assertEqual([len(b["pads"]) for b in banks], [16, 16, 16], pad)
            self.assertEqual(banks[1]["pads"][14]["label"], pad["label"])
        # (a hand-edited file with more than 16 a bank is written as it is)
        long = {"banks": [{"name": "A", "pads": [dict(EMPTY) for _ in range(20)]}]}
        self.assertIs(boxcare.pads_for_export(long), long)

    def test_every_controller_still_counts_twelve_pads_a_bank(self):
        """No mapping moved: what a controller's number 13 played before D156 it plays now (pad 1 of bank B). MIDI, DMX,
        and DMX do not reach pads 13 to 16 until their layouts are drawn again; a Room scene and the autostart take every
        pad of a bank (D163: the new panel's preset lists them all); OSC passes the pad's number on as it always did, so
        the numbers the node used to refuse now play the fourth row."""
        notes = {e["number"]: (e["bank"], e["index"]) for e in midi.builtin_map() if e["kind"] == "note" and e["action"] == "pad"}
        self.assertEqual((notes[36], notes[47], notes[48], notes[71]), ((0, 0), (0, 11), (1, 0), (2, 11)))
        self.assertEqual(len(notes), 36)
        self.assertEqual(max(i for _, i in notes.values()), 11)
        with open(os.path.join(REPO, "mctl", "midi.py")) as f:
            text = f.read()
        self.assertIn('for key, hi in (("bank", 2), ("index", 11)):', text, "a learned Pad action names pads 1 to 12")
        self.assertIn('raise MidiError("pad index must be 0 to 11")', text, "and so does a pad of the controllers' bank")
        with open(os.path.join(REPO, "mctl", "dmx.py")) as f:
            self.assertIn('{"pad": [pad // 12, pad % 12]}', f.read(), "the DMX pad channel: 36 pads, 12 a bank")
        self.assertEqual((dmx.PAD_STEP, dmx.PADS), (6, 36))
        self.assertEqual([dmx.pad_of(v) for v in (5, 6, 77, 78, 221, 222)], [None, 0, 11, 12, 35, None], "value 78 is pad 13 of 36: bank B, pad 1")
        # (a Room scene's pad is any pad of a bank since D163, as the new panel's preset lists every pad that holds
        # something; tests/test_room.py holds its limits)
        self.assertEqual(room._box_pad({"pad": [0, 12]}), {"pad": [0, 12]})
        with self.assertRaises(room.RoomError):
            room._box_pad({"pad": [0, settings.PADS_PER_BANK]})
        # (the pad that plays at power-up is no controller: the Startup menu lists every pad that holds something, so
        # it takes all 16; tests/test_autostart.py holds its limits)
        self.assertEqual(autostart.validate({"mode": "pad", "pad": [0, 15]}, self.settings.data["autostart"])["pad"], [0, 15])
        self.api.autostart = autostart.Autostart(self.api, self.settings, log=lambda *_: None)      # (never started: no thread)
        st, body, _ = self.call("POST", "/api/autostart", {"mode": "pad", "pad": [0, 14]}, token=self.full)
        self.assertEqual((st, body), (400, {"error": "choose a pad that has a clip or a shader"}), "pad 15 is a pad, and empty")
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 15, "label": "Sixteen", "file": "b.mov"}, token=self.full)[0], 200)
        self.assertEqual(self.call("POST", "/api/autostart", {"mode": "pad", "pad": [0, 15]}, token=self.full)[0], 200)
        self.assertEqual(self.api.autostart.run_now(), "started")
        self.assertIs(self.api.autostart.last["ok"], True, "the pad of the fourth row plays at power-up")
        self.assertEqual(self.call("POST", "/api/autostart", {"mode": "off"}, token=self.full)[0], 200)
        # OSC names a pad by bank and number and passes them on: every address that played a pad plays the same pad,
        # and 13 to 16, which the node answered with "no such pad" before, are now pads of the bank
        self.assertEqual(osc.translate("/mctl/pad/2/1", [1.0]), ("/api/play", {"pad": [1, 0]}))
        self.assertEqual(osc.translate("/mctl/pad/1/12", [1.0]), ("/api/play", {"pad": [0, 11]}))
        self.assertEqual(osc.translate("/mctl/play/pad", [3, 12]), ("/api/play", {"pad": [2, 11]}))
        self.assertEqual(osc.translate("/mctl/pad/1/13", [1.0]), ("/api/play", {"pad": [0, 12]}))
        self.assertEqual(self.call("POST", "/api/pads", {"bank": 0, "index": 12, "label": "Thirteen", "file": "a.mp4"}, token=self.full)[0], 200)
        st, body, _ = self.call("POST", "/api/play", osc.translate("/mctl/pad/1/13", [1.0])[1], token=self.full)
        self.assertEqual((st, body.get("playing")), (200, "a.mp4"))
        self.assertEqual(self.call("POST", "/api/play", osc.translate("/mctl/pad/1/17", [1.0])[1], token=self.full)[1], {"error": "no such pad"})


@unittest.skipUnless(have_before(), "no %s here to read the release before from" % BEFORE)
class RollbackTest(unittest.TestCase):
    """The release before D156, its own code and its own test fixture read from git, on a settings file this code
    filled up to 16 pads a bank."""

    def test_the_release_before_starts_on_sixteen_pads_and_loses_none(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        path = os.path.join(tmp, "settings.json")
        old_file(path)
        s = Settings(path)
        s.load()
        # the backup this code writes while pads 13 to 16 are empty: 12 a bank (boxcare.pads_for_export)
        twelve = os.path.join(tmp, "export-pads.json")
        with open(twelve, "w") as f:
            json.dump(boxcare.pads_for_export(s.data["pads"]), f)
        s.data["pads"]["banks"][0]["pads"][13] = {"label": "Fourteen", "file": "b.mov", "ending": "stop"}
        s.save()
        old = os.path.join(tmp, "before")
        os.makedirs(old)
        tar = subprocess.run(["git", "-C", REPO, "archive", BEFORE, "mctl", "tests"], check=True, capture_output=True).stdout
        subprocess.run(["tar", "-x", "-C", old], input=tar, check=True)
        with open(os.path.join(old, "mctl", "settings.py")) as f:
            self.assertNotIn("PADS_PER_BANK", f.read(), "this is the release before")
        script = r'''
import json, os, sys, unittest
from mctl.settings import Settings, SCHEMA
from mctl import boxcare
from tests.test_server import ServerBase

SEEN = {}


class Old(ServerBase):
    def test_it(self):
        with open(os.environ["SIXTEEN"]) as f:
            new = json.load(f)
        SEEN["schema"] = (new["schema"], SCHEMA)
        self.settings.data["pads"] = new["pads"]
        self.settings.save()
        again = Settings(self.settings.path)
        again.load()                                   # the release before reads its own file with 16 pads a bank
        SEEN["loaded"] = [len(b["pads"]) for b in again.data["pads"]["banks"]]
        token = self.pair()[0]
        st, body, _ = self.call("GET", "/api/pads", token=token)
        SEEN["pads"] = (st, [len(b["pads"]) for b in body["banks"]])
        SEEN["status"] = self.call("GET", "/api/status", token=token)[0]
        st, body, _ = self.call("POST", "/api/play", {"pad": [0, 0]}, token=token)
        SEEN["play first"] = (st, body.get("playing"))
        SEEN["play twelfth"] = self.call("POST", "/api/play", {"pad": [0, 11]}, token=token)[0]
        st, body, _ = self.call("POST", "/api/play", {"pad": [0, 13]}, token=token)
        SEEN["play fourteenth"] = (st, body)
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 13, "label": "x", "file": "a.mp4"}, token=token)
        SEEN["set fourteenth"] = (st, body)
        st, body, _ = self.call("POST", "/api/pads", {"bank": 0, "index": 1, "label": "Two", "file": "a.mp4"}, token=token)
        SEEN["set second"] = (st, len(body["banks"][0]["pads"]))
        with open(self.settings.path) as f:
            kept = json.load(f)["pads"]["banks"][0]["pads"]
        SEEN["kept"] = [kept[0]["label"], kept[1]["label"], kept[11]["label"], kept[13], len(kept)]
        # a node that was set to start pad 14 at power-up: the release before says why it does not, and goes on
        from mctl import autostart
        self.settings.data["autostart"] = dict(autostart.default_autostart(), mode="pad", pad=[0, 13])
        auto = autostart.Autostart(self.api, self.settings, log=lambda *_: None)
        SEEN["autostart"] = [auto.run_now(), auto.last["ok"]]
        try:
            boxcare.check_pads(new["pads"], None)
            SEEN["import"] = "taken"
        except ValueError as e:
            SEEN["import"] = str(e)
        with open(os.environ["TWELVE"]) as f:
            back = boxcare.check_pads(json.load(f), None)
        SEEN["import twelve"] = [[len(b["pads"]) for b in back["banks"]], back["banks"][0]["pads"][0]["label"], back["banks"][0]["pads"][11]["label"]]


result = unittest.TextTestRunner(stream=sys.stderr).run(unittest.defaultTestLoader.loadTestsFromTestCase(Old))
print(json.dumps({"ok": result.wasSuccessful(), "seen": SEEN}))
'''
        run = subprocess.run([sys.executable, "-c", script], cwd=old, capture_output=True, text=True, timeout=120,
                             env=dict(os.environ, PYTHONPATH=old, SIXTEEN=path, TWELVE=twelve))
        self.assertEqual(run.returncode, 0, run.stderr[-3000:])
        out = json.loads(run.stdout.strip().split("\n")[-1])
        self.assertTrue(out["ok"], run.stderr[-3000:])
        seen = out["seen"]
        self.assertEqual(seen["schema"], [settings.SCHEMA, settings.SCHEMA], "the same schema, so it loads the file")
        self.assertEqual(seen["loaded"], [16, 16, 16])
        self.assertEqual(seen["pads"], [200, [16, 16, 16]])
        self.assertEqual(seen["status"], 200)
        self.assertEqual(seen["play first"], [200, "a.mp4"])
        self.assertEqual(seen["play twelfth"], 200)
        self.assertEqual(seen["play fourteenth"], [400, {"error": "no such pad"}], "refused by its number, not a crash")
        self.assertEqual(seen["set fourteenth"][0], 400)
        self.assertEqual(seen["set second"], [200, 16])
        self.assertEqual(seen["kept"], ["First", "Two", "Last", {"label": "Fourteen", "file": "b.mov", "ending": "stop"}, 16],
                         "a save by the release before keeps pads 13 to 16 as they were")
        self.assertEqual(seen["autostart"], ["no such pad", False], "a pad of the fourth row set to start at power-up: said, not a crash")
        self.assertEqual(seen["import"], "a bank has 12 pads", "it refuses a backup file made after D156 that uses pad 14; said in D156")
        self.assertEqual(seen["import twelve"], [[12, 12, 12], "First", "Last"], "and imports one made while pads 13 to 16 were empty")


if __name__ == "__main__":
    unittest.main()
