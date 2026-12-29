# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The screen's mode (D90): which mode Automatic takes for each kind of screen, the exact --drm-mode text, the
fallbacks, the try that goes back by itself, the mapping through a change of size and of shape, and rollback.

Nothing here has a real screen: the lists are written as mpv 0.40 prints them (`mpv --drm-mode=help`), and the
player is a stand-in. What only a Pi can show is in tools/DEVICE-TESTING.md (D90's rows)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import tests  # noqa: F401  (the lock order and a temp folder of its own, tests/__init__.py)
from mctl import mapper as M, screenmode as S
from mctl.player import Player, PlayerError
from mctl.settings import Settings

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOT = "11111111-2222-3333-4444-555555555555"


def help_text(*modes, connector="HDMI-A-1", card=0):
    """What mpv prints for one screen: "  Mode N: name (WxH@R.RRHz)"."""
    lines = ["Available modes for drm-connector=%d.%s" % (card, connector)]
    for i, m in enumerate(modes):
        name, hz = m if isinstance(m, tuple) else (m.split("@")[0], m.split("@")[1])
        size = name.rstrip("i")
        lines.append("  Mode %d: %s (%s@%sHz)" % (i, name, size, hz))
    return "\n".join(lines) + "\n"


# The lists, in the kernel's order (its own mode first, then larger before smaller, faster before slower).
XGA = help_text("1024x768@60.00", "1920x1080@60.00", "1920x1080@59.94", "1920x1080@50.00", ("1920x1080i", "60.00"),
                "1280x1024@60.02", "1280x720@60.00", "1280x720@50.00", "1024x768@75.03", "800x600@60.32", "640x480@59.94")
HD = help_text("1920x1080@60.00", "1920x1080@59.94", "1920x1080@50.00", "1920x1080@24.00", "1280x720@60.00",
               "1280x720@50.00", "720x576@50.00", "720x480@59.94")
WUXGA = help_text("1920x1200@59.95", "1920x1080@60.00", "1920x1080@50.00", "1600x1200@60.00", "1680x1050@59.88",
                  "1280x720@60.00")
# the owner's monitor: its own mode is 1440p at 75 Hz, with 60 and 50 below it
MONITOR = help_text("2560x1440@74.97", "2560x1440@59.95", "1920x1080@75.00", "1920x1080@60.00", "1920x1080@59.94",
                    "1920x1080@50.00", "1680x1050@59.95", "1600x900@60.00", "1280x1024@75.02", "1280x720@60.00",
                    "1280x720@50.00", "1024x768@60.00", "800x600@60.32")
ONLY_50 = help_text("1920x1080@50.00", "1280x720@50.00", "720x576@50.00")
UHD = help_text("3840x2160@60.00", "3840x2160@30.00", "2560x1440@59.95", "1920x1080@60.00", "1920x1080@50.00")
WIDE = help_text("3440x1440@59.97", "2560x1080@60.00", "1920x1080@60.00", "1280x720@60.00")
NO_60 = help_text("1920x1080@75.00", "1280x720@75.00")


def modes(text):
    return S.parse_help(text)[0]["modes"]


def connected():
    """A Pi 4 as the kernel shows it (/sys/class/drm): its outputs are card1's, card0 is v3d with none (D91)."""
    return [{"connector": "HDMI-A-1", "status": "connected", "modes": [], "card": 1},
            {"connector": "HDMI-A-2", "status": "disconnected", "modes": [], "card": 1}]


class ParseTest(unittest.TestCase):
    def test_mpvs_list_is_read_with_the_rate_as_mpv_prints_it(self):
        screens = S.parse_help("[vo/gpu/drm] noise\n" + XGA)
        self.assertEqual([(s["card"], s["connector"]) for s in screens], [(0, "HDMI-A-1")])
        m = screens[0]["modes"]
        self.assertEqual(len(m), 11)
        self.assertEqual(m[0], {"index": 0, "name": "1024x768", "width": 1024, "height": 768, "hz": 60.0,
                                "text": "1024x768@60.00", "interlaced": False})
        self.assertEqual((m[4]["text"], m[4]["interlaced"]), ("1920x1080@60.00", True))
        self.assertEqual(m[2]["text"], "1920x1080@59.94")

    def test_two_screens_and_nothing_else(self):
        both = S.parse_help(HD + help_text("1024x768@60.00", connector="HDMI-A-2"))
        self.assertEqual([s["connector"] for s in both], ["HDMI-A-1", "HDMI-A-2"])
        self.assertEqual(S.parse_help(""), [])
        self.assertEqual(S.parse_help("Mode 0: 1920x1080 (1920x1080@60.00Hz)"), [], "a mode with no screen before it is nobody's")
        self.assertEqual(S.parse_help("Available modes for drm-connector=0.HDMI-A-1\n  Mode 0: x (1920x1080@60Hz)")[0]["modes"], [],
                         "a rate that is not mpv's %.2f is not taken")

    def test_list_modes_runs_mpv_and_says_why_not(self):
        calls = []

        def run(cmd, **kw):
            calls.append((cmd, kw.get("timeout")))
            return subprocess.CompletedProcess(cmd, 0, stdout=MONITOR, stderr="")
        screens, problem = S.list_modes("mpvx", run)
        self.assertEqual((calls[0][0], calls[0][1]), (["mpvx", "--no-config", "--drm-mode=help"], S.HELP_TIMEOUT))
        self.assertEqual((len(screens), problem), (1, ""))

        def gone(cmd, **kw):
            raise FileNotFoundError(cmd[0])
        self.assertEqual(S.list_modes("mpv", gone), ([], "mpv is not installed"))

        def slow(cmd, **kw):
            raise subprocess.TimeoutExpired(cmd, 8)
        self.assertEqual(S.list_modes("mpv", slow)[0], [])
        empty = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")   # noqa: E731
        self.assertEqual(S.list_modes("mpv", empty), ([], "mpv listed no screen"))


class AutomaticTest(unittest.TestCase):
    def pick(self, text):
        m, why = S.automatic(modes(text))
        return m["text"] if m else None, why

    def test_an_xga_projector_gets_its_own_1024x768_at_60(self):
        self.assertEqual(self.pick(XGA), ("1024x768@60.00", "the screen's own mode"))

    def test_a_1080p_projector_gets_1080p60(self):
        self.assertEqual(self.pick(HD)[0], "1920x1080@60.00")

    def test_a_wuxga_screen_gets_1920x1200_at_its_own_59_95(self):
        self.assertEqual(self.pick(WUXGA)[0], "1920x1200@59.95")

    def test_the_1440p_monitor_at_75_gets_1080p_at_60_not_75_or_50(self):
        text, why = self.pick(MONITOR)
        self.assertEqual(text, "1920x1080@60.00")
        self.assertIn("2560 x 1440 at 74.97 Hz", why)

    def test_a_screen_with_only_50_gets_1080p50(self):
        self.assertEqual(self.pick(ONLY_50)[0], "1920x1080@50.00")

    def test_a_4k_tv_and_an_ultrawide_get_1080p60(self):
        self.assertEqual(self.pick(UHD)[0], "1920x1080@60.00")
        text, why = self.pick(WIDE)
        self.assertEqual(text, "1920x1080@60.00")
        self.assertIn("no smaller mode of its own shape", why)

    def test_the_own_shape_comes_before_1080p(self):
        wide = help_text("2560x1600@59.97", "1920x1200@59.95", "1920x1080@60.00", "1680x1050@59.95")
        self.assertEqual(self.pick(wide)[0], "1920x1200@59.95")
        no1200 = help_text("2560x1600@59.97", "1920x1080@60.00", "1680x1050@59.95")
        self.assertEqual(self.pick(no1200)[0], "1680x1050@59.95", "16:10 kept before 1080p, as decided")

    def test_nothing_at_60_or_50_and_an_empty_list_give_no_mode(self):
        self.assertEqual(self.pick(NO_60)[0], None)
        self.assertEqual(S.automatic([]), (None, "the screen lists no mode"))
        self.assertEqual(S.automatic(modes(help_text(("1920x1080i", "60.00"))))[0], None, "an interlaced mode is never chosen")

    def test_the_rate_classes(self):
        self.assertEqual([S.rate_class(h) for h in (59.94, 59.95, 60.0, 60.02, 59.88, 50.0, 49.95, 75.0, 30.0, 59.7)],
                         [60, 60, 60, 60, 60, 50, 50, None, None, None])


class DrmValueTest(unittest.TestCase):
    def test_the_text_is_mpvs_own_with_two_decimals(self):
        m = modes(MONITOR)
        auto = S.automatic(m)[0]
        self.assertEqual(S.drm_value(auto, m), "1920x1080@60.00")
        self.assertEqual(S.drm_value(m[4], m), "1920x1080@59.94")
        self.assertEqual(S.mode_text(1024, 768, 60.0039), "1024x768@60.00")

    def test_an_interlaced_mode_with_the_same_numbers_first_makes_it_the_index(self):
        m = modes(help_text(("1920x1080i", "60.00"), "1920x1080@60.00", "1280x720@60.00"))
        self.assertEqual(S.drm_value(m[1], m), "1")
        self.assertEqual(S.drm_value(m[2], m), "1280x720@60.00")

    def test_mpv_matches_the_text_as_its_own_code_does(self):
        """drm_common.c: (int)round(refresh*100) == (int)round(mode_refresh*100), the mode's rate from its timings."""
        timings = {"1920x1080@60.00": (148500, 2200, 1125), "1920x1080@59.94": (148352, 2200, 1125),
                   "1024x768@60.00": (65000, 1344, 806), "1920x1200@59.95": (154000, 2080, 1235)}
        for text, (clock, htotal, vtotal) in timings.items():
            rate = clock * 1000.0 / htotal / vtotal
            self.assertEqual(S.mode_text(1, 1, rate).split("@")[1], text.split("@")[1])
            self.assertEqual(int(round(float(text.split("@")[1]) * 100)), int(round(rate * 100)), text)


class DecideTest(unittest.TestCase):
    def decide(self, wanted, text=MONITOR, sysfs=None, boot=BOOT):
        screens = S.parse_help(text)
        return S.decide(S.clean_wanted(wanted), screens, "", connected() if sysfs is None else sysfs, boot)

    def test_automatic(self):
        rep = self.decide({})
        self.assertEqual((rep["asked"], rep["used"], rep["arg"], rep["why"]), ("auto", "1920x1080@60.00", "--drm-mode=1920x1080@60.00", ""))
        self.assertEqual((rep["connector"], rep["own"], rep["automatic"]), ("HDMI-A-1", "2560x1440@74.97", "1920x1080@60.00"))

    def test_a_mode_chosen_by_hand(self):
        rep = self.decide({"mode": "1920x1080@50.00"})
        self.assertEqual((rep["used"], rep["arg"], rep["why"]), ("1920x1080@50.00", "--drm-mode=1920x1080@50.00", ""))

    def test_a_chosen_mode_the_screen_does_not_offer_now_is_automatic_and_says_so(self):
        rep = self.decide({"mode": "1920x1080@50.00"}, text=XGA.replace("1920x1080@50.00", "1920x1080@48.00"))
        self.assertEqual(rep["used"], "1024x768@60.00")
        self.assertEqual(rep["why"], "1920 x 1080 at 50 Hz is not offered by this screen now, so Automatic is used: 1024 x 768 at 60 Hz")
        rep = self.decide({"mode": "1920x1080@60.00"}, text=help_text(("1920x1080i", "60.00"), "1280x720@60.00"))
        self.assertEqual(rep["used"], "1280x720@60.00", "an interlaced mode is not a chosen mode's stand-in")

    def test_a_try_is_taken_only_in_the_boot_it_was_made(self):
        wanted = {"mode": "auto", "trial": {"mode": "1920x1080@50.00", "boot": BOOT}}
        rep = self.decide(wanted)
        self.assertEqual((rep["asked"], rep["trial"], rep["used"]), ("1920x1080@50.00", True, "1920x1080@50.00"))
        rep = self.decide(wanted, boot="another-boot")
        self.assertEqual((rep["asked"], rep["trial"], rep["used"]), ("auto", False, "1920x1080@60.00"))

    PI_ARGS = ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"]

    def test_a_mode_that_did_not_start_is_not_given_again_in_this_boot(self):
        wanted = {"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT, "args": self.PI_ARGS}}
        rep = self.decide(wanted)
        self.assertEqual((rep["used"], rep["arg"], rep.get("device_arg"), rep.get("connector_arg")), (None, None, None, None))
        self.assertEqual(rep["why"], "1920 x 1080 at 60 Hz did not start on this screen, so the screen's own mode is used")
        self.assertEqual(self.decide(wanted, boot="next")["used"], "1920x1080@60.00", "after a restart of the box it is tried again")

    def test_a_skip_earned_by_other_arguments_does_not_bar_these(self):
        """D92, the test Pi (2026-10-16): the skip from a try with other arguments, same boot, same mode text."""
        for other in (["--drm-mode=1920x1080@60.00"],                                       # no card known then
                      ["--drm-device=/dev/dri/card0", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"],
                      ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-2", "--drm-mode=1920x1080@60.00"]):
            rep = self.decide({"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT, "args": other}})
            self.assertEqual(S.screen_args(rep), self.PI_ARGS, other)
            self.assertEqual(rep["why"], "", other)
        bad = ["--drm-connector=0.HDMI-A-1", "--drm-mode=1920x1080@60.00"]                   # what #140 fixed: not a skip at all
        self.assertNotIn("skip", S.clean_wanted({"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT, "args": bad}}))
        rep = self.decide({"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT, "args": bad}})
        self.assertEqual(S.screen_args(rep), self.PI_ARGS)

    def test_a_skip_of_the_shape_before_d92_is_ignored(self):
        """No "args": it does not say what it was earned with, so it is dropped; the same arguments are then tried at
        most once more, and a failure earns a skip of the new shape (ScreenTest)."""
        old = {"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT}}
        self.assertEqual(S.clean_wanted(old), {"mode": "auto"})
        rep = self.decide(old)
        self.assertEqual((S.screen_args(rep), rep["why"]), (self.PI_ARGS, ""))

    def test_a_skips_arguments_are_checked(self):
        for args in ([], None, "--drm-mode=1920x1080@60.00", ["--drm-mode=1920x1080@60"], ["--drm-mode=1920x1080@60.00"] * 4,
                     ["--drm-device=/etc/shadow", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"],
                     ["--drm-connector=HDMI-A-1", "--drm-device=/dev/dri/card1", "--drm-mode=1920x1080@60.00"], [5]):
            self.assertNotIn("skip", S.clean_wanted({"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT, "args": args}}), args)
        one = {"mode": "1920x1080@60.00", "boot": BOOT, "args": self.PI_ARGS}
        self.assertEqual(S.clean_wanted({"skip": dict(one, x=1)})["skip"], [one], "a single skip is a list of one")
        self.assertEqual(S.clean_wanted({"skip": [one, {"mode": "1920x1080@60.00", "boot": BOOT}, "x", None]})["skip"], [one],
                         "a bad entry is dropped, the good one kept")
        many = [dict(one, args=["--drm-mode=%d" % i]) for i in range(20)]
        self.assertEqual(S.clean_wanted({"skip": many})["skip"], many[-S.MAX_SKIPS:], "the newest eight")

    def test_sets_that_alternate_stay_barred_after_one_try_each(self):
        """The review of #141 (Low): with one skip, A then B then A again cost a dark start every round."""
        a = ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"]
        b = ["--drm-mode=1920x1080@60.00"]
        w = S.clean_wanted({"skip": S.with_skip({}, BOOT, "1920x1080@60.00", a)})
        w = S.clean_wanted({"skip": S.with_skip(w, BOOT, "1920x1080@60.00", b)})
        self.assertTrue(S.barred(w, BOOT, a) and S.barred(w, BOOT, b), "both kept")
        self.assertFalse(S.barred(w, "next", a), "only for that boot")
        self.assertEqual(S.with_skip(w, BOOT, "1920x1080@60.00", a)[-1]["args"], a, "a repeat is moved, not doubled")
        self.assertEqual(len(S.with_skip(w, BOOT, "1920x1080@60.00", a)), 2)
        for i in range(20):
            w = S.clean_wanted({"skip": S.with_skip(w, BOOT, "1920x1080@60.00", ["--drm-mode=%d" % i])})
        self.assertEqual(len(w["skip"]), S.MAX_SKIPS, "bounded")
        self.assertEqual(S.with_skip(w, "next", "1920x1080@60.00", a), [{"mode": "1920x1080@60.00", "boot": "next", "args": a}],
                         "a new boot clears the old ones")

    def test_no_screen_connected_is_as_before(self):
        rep = S.decide({"mode": "auto"}, [], "", [{"connector": "HDMI-A-1", "status": "disconnected", "modes": []}], BOOT)
        self.assertEqual((rep["used"], rep["arg"]), (None, None))
        self.assertIn("no screen is connected", rep["why"])
        rep = S.decide({"mode": "auto"}, [], "mpv did not list the modes (TimeoutExpired)", connected(), BOOT)
        self.assertEqual(rep["arg"], None)
        self.assertIn("could not be read (mpv did not list the modes (TimeoutExpired))", rep["why"])

    def test_nothing_at_60_or_50_is_the_screens_own_and_says_so(self):
        rep = self.decide({}, text=NO_60)
        self.assertEqual(rep["arg"], None)
        self.assertIn("no mode up to 1920 x 1200 at 60 or 50 Hz", rep["why"])

    def test_what_the_player_takes_from_the_file_is_checked(self):
        self.assertEqual(S.clean_wanted({"mode": "1920x1080@60"}), {"mode": "auto"})
        self.assertEqual(S.clean_wanted({"mode": "$(reboot)"}), {"mode": "auto"})
        self.assertEqual(S.clean_wanted({"mode": "auto", "trial": {"mode": "1x1@1.00", "boot": BOOT}}), {"mode": "auto"})
        self.assertEqual(S.clean_wanted({"mode": "auto", "trial": {"mode": "10x10@1.00", "boot": 5}}), {"mode": "auto"})


def sysfs(*entries):
    """/sys/class/drm as hardware.drm_connectors reads it: (card, connector, status)."""
    return [{"card": card, "connector": name, "status": status, "modes": []} for card, name, status in entries]


class CardTest(unittest.TestCase):
    """D91: which card and which screen mpv is told, and the exact arguments, for the layouts there are.

    mpv 0.40 (video/out/drm_common.c): `--drm-connector=<name>` is compared whole with each connector's own name
    ("HDMI-A-1"); a "1." in front is no card number but part of the name, so no connector matches and the player has
    no screen. The number help prints ("drm-connector=0.HDMI-A-1") is the screen's card's place in libdrm's list of
    devices; the card is picked by `--drm-device=PATH` or, without it, as the first card with KMS and a connected
    output. So the card is taken from the kernel's name for the output (cardN-NAME is /dev/dri/cardN)."""

    def args(self, text, layout, wanted=None):
        rep = S.decide(S.clean_wanted(wanted or {}), S.parse_help(text), "", layout, BOOT)
        return [a for a in (rep.get("device_arg"), rep.get("connector_arg"), rep["arg"]) if a], rep

    def test_a_pi_4_its_hdmi_is_card1_whatever_number_mpv_prints(self):
        """The test Pi (2026-10-16): card0 is v3d (no outputs), the HDMI ports are card1's; mpv printed 0."""
        layout = sysfs((1, "HDMI-A-1", "connected"), (1, "HDMI-A-2", "disconnected"))
        argv, rep = self.args(help_text("2560x1440@59.95", "1920x1080@60.00", "1024x768@60.00", card=0), layout)
        self.assertEqual(argv, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"])
        self.assertEqual(rep["card"], 1)
        argv, _ = self.args(help_text("1920x1080@60.00", connector="HDMI-A-2", card=1),
                            sysfs((1, "HDMI-A-1", "disconnected"), (1, "HDMI-A-2", "connected")))
        self.assertEqual(argv, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-2", "--drm-mode=1920x1080@60.00"])

    def test_a_pc_with_one_card(self):
        layout = sysfs((0, "DP-1", "disconnected"), (0, "HDMI-A-1", "connected"), (0, "eDP-1", "connected"))
        text = help_text("1920x1080@60.00", connector="HDMI-A-1", card=0) + help_text("1366x768@60.00", connector="eDP-1", card=0)
        argv, _ = self.args(text, layout)
        self.assertEqual(argv, ["--drm-device=/dev/dri/card0", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"])

    def test_a_board_with_two_cards_the_hdmi_screen_and_its_own_card(self):
        """A Pi 5 kind of board: v3d card0 with nothing, HDMI on card1, composite on card2; mpv numbers them 0 and 1."""
        layout = sysfs((1, "HDMI-A-1", "connected"), (1, "HDMI-A-2", "disconnected"), (2, "Composite-1", "connected"))
        text = help_text("720x576@50.00", connector="Composite-1", card=0) + help_text("1024x768@60.00", "1920x1080@60.00", card=1)
        argv, rep = self.args(text, layout)
        self.assertEqual(argv, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1024x768@60.00"])
        argv, rep = self.args(help_text("720x576@50.00", connector="Composite-1", card=0), sysfs((2, "Composite-1", "connected")))
        self.assertEqual(argv, ["--drm-device=/dev/dri/card2", "--drm-connector=Composite-1", "--drm-mode=720x576@50.00"],
                         "no HDMI: the one there is")

    def test_one_name_on_two_cards_or_no_card_known_passes_the_mode_alone(self):
        two = sysfs((0, "HDMI-A-1", "connected"), (1, "HDMI-A-1", "connected"))
        argv, rep = self.args(help_text("1920x1080@60.00"), two)
        self.assertEqual((argv, rep["card"]), (["--drm-mode=1920x1080@60.00"], None))
        argv, _ = self.args(help_text("1920x1080@60.00"), [{"connector": "HDMI-A-1", "status": "connected", "modes": []}])
        self.assertEqual(argv, ["--drm-mode=1920x1080@60.00"], "a list without cards (an older reader): mpv's own pick")

    def test_never_a_card_number_in_the_connector_and_the_report_checks_both(self):
        _, rep = self.args(help_text("1920x1080@60.00", card=0), sysfs((1, "HDMI-A-1", "connected")))
        clean = S.clean_report(dict(rep, pid=1))
        self.assertEqual((clean["device_arg"], clean["connector_arg"], clean["card"]),
                         ("--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", 1))
        for bad in ("--drm-connector=0.HDMI-A-1", "--drm-connector=x;reboot"):
            self.assertIsNone(S.clean_report(dict(rep, connector_arg=bad))["connector_arg"], bad)
        for bad in ("--drm-device=/etc/shadow", "--drm-device=/dev/dri/../sda", "--drm-device=/dev/dri/renderD128"):
            self.assertIsNone(S.clean_report(dict(rep, device_arg=bad))["device_arg"], bad)

    def test_the_kernels_card_number_from_sys(self):
        from mctl import hardware
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        for name, status in (("card1-HDMI-A-1", "connected"), ("card1-HDMI-A-2", "disconnected"), ("card1-Writeback-1", "unknown")):
            os.makedirs(os.path.join(tmp, "sys/class/drm", name))
            with open(os.path.join(tmp, "sys/class/drm", name, "status"), "w") as f:
                f.write(status + "\n")
        os.makedirs(os.path.join(tmp, "sys/class/drm/card0"))          # v3d: a card with no outputs (no dash, not listed)
        self.assertEqual([(c["card"], c["connector"], c["status"]) for c in hardware.drm_connectors(tmp)],
                         [(1, "HDMI-A-1", "connected"), (1, "HDMI-A-2", "disconnected"), (1, "Writeback-1", "unknown")])


class PrepareTest(unittest.TestCase):
    def setUp(self):
        self.state = tempfile.mkdtemp()
        self.run_dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.state, True)
        self.addCleanup(shutil.rmtree, self.run_dir, True)
        self.env = {"NXLX_STATE_DIR": self.state}
        self.asked = []

    def run_mpv(self, text):
        def run(cmd, **kw):
            self.asked.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout=text, stderr="")
        return run

    def prepare(self, args=("--vo=gpu", "--gpu-context=drm"), text=MONITOR, sysfs=None):
        lines = []
        out = S.prepare(list(args), self.run_dir, "mpv", env=self.env, run=self.run_mpv(text),
                        sysfs=connected() if sysfs is None else sysfs, boot=BOOT, log=lines.append)
        return out, lines

    def report(self):
        with open(os.path.join(self.run_dir, S.REPORT)) as f:
            return json.load(f)

    def test_the_argument_and_the_report(self):
        out, lines = self.prepare()
        self.assertEqual(out, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"])
        rep = self.report()
        self.assertEqual((rep["used"], rep["pid"], rep["boot"]), ("1920x1080@60.00", os.getpid(), BOOT))
        self.assertEqual(oct(os.stat(os.path.join(self.run_dir, S.REPORT)).st_mode & 0o777), "0o640")
        self.assertEqual(lines, ["nxlx-player: screen output: 1920 x 1080 at 60 Hz on HDMI-A-1 (--drm-device=/dev/dri/card1 --drm-connector=HDMI-A-1 --drm-mode=1920x1080@60.00)"])

    def test_the_wanted_file_is_read(self):
        S.write_json(os.path.join(self.state, S.WANTED), {"mode": "1280x720@50.00"})
        self.assertEqual(self.prepare()[0], ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1280x720@50.00"])
        S.write_json(os.path.join(self.state, S.WANTED), {"mode": "1280x720@51.00"})
        out, lines = self.prepare()
        self.assertEqual(out, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"])
        self.assertIn("is not offered by this screen now, so Automatic is used", lines[0])
        with open(os.path.join(self.state, S.WANTED), "w") as f:
            f.write("not json")
        self.assertEqual(self.prepare()[0], ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"], "a damaged file is Automatic")

    def test_nothing_where_mpv_does_not_draw_through_drm_or_a_mode_was_given_by_hand(self):
        self.assertEqual(self.prepare(args=("--vo=gpu",))[0], [])
        self.assertEqual(self.prepare(args=("--gpu-context=drm", "--drm-mode=1024x768"))[0], [])
        self.assertEqual(self.asked, [], "mpv was not asked")
        self.assertFalse(os.path.exists(os.path.join(self.run_dir, S.REPORT)))

    def test_no_screen_connected_asks_mpv_nothing_and_passes_nothing(self):
        out, lines = self.prepare(sysfs=[{"connector": "HDMI-A-1", "status": "disconnected", "modes": []}])
        self.assertEqual((out, self.asked), ([], []))
        self.assertIn("no screen is connected", self.report()["why"])

    def test_a_failure_anywhere_starts_the_player_as_before(self):
        def boom(cmd, **kw):
            raise RuntimeError("no")
        out = S.prepare(["--gpu-context=drm"], self.run_dir, "mpv", env=self.env, run=boom, sysfs=connected(), boot=BOOT)
        self.assertEqual(out, [])
        self.assertEqual(self.report()["why"], "the mode was not chosen (RuntimeError)")
        out = S.prepare(["--gpu-context=drm"], os.path.join(self.run_dir, "missing"), "mpv", env=self.env,
                        run=self.run_mpv(MONITOR), sysfs=connected(), boot=BOOT)
        self.assertEqual(out, ["--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"], "a report that cannot be written does not stop the mode")

    def test_serve_passes_it_to_mpv(self):
        p = Player(mpv_bin="mpv", extra_args=["--vo=gpu", "--gpu-context=drm"], rundir=self.run_dir)
        seen = []
        with mock.patch("mctl.player.detach_socket_opener"), \
                mock.patch("mctl.player.os.execvp", side_effect=lambda f, a: seen.append(a)), \
                mock.patch("mctl.screenmode.list_modes", return_value=(S.parse_help(XGA), "")), \
                mock.patch("mctl.screenmode.hardware.drm_connectors", return_value=connected()), \
                mock.patch.dict(os.environ, self.env):
            p.serve()
        self.assertEqual(seen[0][-1], "--drm-mode=1024x768@60.00")
        self.assertIn("--gpu-context=drm", seen[0])


class FakeTimer:
    def __init__(self, seconds, fn):
        self.seconds, self.fn, self.cancelled, self.started = seconds, fn, False, False

    def start(self):
        self.started = True

    def cancel(self):
        self.cancelled = True


class ScreenTest(unittest.TestCase):
    """The panel's half against a stand-in player: a quit makes a new pid, whose report the test writes as the
    player's service would."""

    class Player:
        def __init__(self, test):
            self.test, self.pid, self.quits, self.vo, self.texts = test, 100, 0, "gpu", []
            outer = self

            class Ipc:
                def request(self, *a):
                    if a[0] == "show-text":
                        outer.texts.append(a[1:])
                        return None
                    key = a[1]
                    if key == "pid":
                        return outer.pid
                    if key == "current-vo":
                        if isinstance(outer.vo, Exception):
                            raise outer.vo                          # a word with the player that failed (L3)
                        if not outer.vo:
                            raise PlayerError("mpv: property unavailable")      # what Ipc.request says for mpv's answer
                        return outer.vo
                    if key == "path":
                        return getattr(outer, "path", None)
                    return {"display-width": 1920, "display-height": 1080, "display-fps": 60.0}.get(key)
            self.ipc = Ipc()

        def quit(self):
            self.quits += 1
            self.pid += 1
            if hasattr(self, "next_vo"):                    # the next player's screen (a projector that woke up)
                self.vo = self.next_vo
            self.test.player_started()

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.state, self.pdir = os.path.join(self.tmp, "state"), os.path.join(self.tmp, "player")
        os.makedirs(self.state)
        os.makedirs(self.pdir)
        self.settings = Settings(os.path.join(self.state, "settings.json"))
        self.settings.load()
        self.now = [1000.0]
        self.timers = []
        self.text = MONITOR
        self.layout = connected()
        self.boot = BOOT
        self.lines = []

        class Api:
            pass
        self.api = Api()
        self.api.player = self.Player(self)
        self.api.access_on_screen = lambda: False
        self.api.is_test_pattern = lambda path: isinstance(path, str) and path.startswith(S.PATTERN_PREFIX)
        self.screen = S.Screen(self.api, self.settings, self.state, self.pdir, log=self.lines.append,
                               clock=lambda: self.now[0], boot=lambda: self.boot, timer=self.timer,
                               connectors=lambda: self.layout)
        self.player_started()

    def timer(self, seconds, fn):
        t = FakeTimer(seconds, fn)
        self.timers.append(t)
        return t

    def player_started(self):
        """What `nxlx-player serve` does at each start: decide, and write the report with the new player's pid."""
        rep = S.decide(S.clean_wanted(S.read_json(os.path.join(self.state, S.WANTED))), S.parse_help(self.text), "",
                       self.layout, self.boot)
        rep.update(pid=self.api.player.pid, boot=self.boot, at=0)
        S.write_json(os.path.join(self.pdir, S.REPORT), rep)

    def wanted(self):
        return S.read_json(os.path.join(self.state, S.WANTED))

    def later(self, seconds):
        self.now[0] += seconds

    def test_a_player_without_a_screen_is_known_by_its_own_report_until_the_next_one_has_it(self):
        self.assertFalse(self.screen.without_screen(self.api.player.pid))
        text, layout = self.text, self.layout
        self.text, self.layout = "", [dict(c, status="disconnected", modes=[]) for c in layout]
        self.api.player.pid += 1
        self.player_started()
        blind = self.api.player.pid
        self.assertTrue(self.screen.without_screen(blind))
        self.assertFalse(self.screen.without_screen(blind + 1), "the report is another player's")
        self.assertFalse(self.screen.without_screen(None))
        self.assertIn("no screen is connected", self.screen.brief()["why"])
        self.text, self.layout = text, layout               # the screen comes and the player starts again
        self.api.player.pid += 1
        self.player_started()
        self.assertFalse(self.screen.without_screen(self.api.player.pid))
        self.assertEqual((self.screen.brief()["used"], self.screen.brief()["why"]), ("1920x1080@60.00", ""))

    def test_the_page_lists_the_screens_modes_automatic_first_and_says_what_is_used(self):
        st = self.screen.state()
        self.assertEqual((st["saved"], st["used"], st["automatic"], st["own"], st["why"]),
                         ("auto", "1920x1080@60.00", "1920x1080@60.00", "2560x1440@74.97", ""))
        self.assertEqual(st["modes"][0], {"mode": "2560x1440@74.97", "width": 2560, "height": 1440, "hz": 74.97, "words": "2560 x 1440 at 74.97 Hz"})
        self.assertEqual(len(st["modes"]), 13)
        self.assertEqual(st["display"], {"width": 1920, "height": 1080, "hz": 60.0})
        self.assertEqual(self.screen.brief(), {"asked": "auto", "used": "1920x1080@60.00", "why": ""})

    def test_a_change_is_tried_counts_down_once_the_player_is_back_and_goes_back_by_itself(self):
        st = self.screen.choose("1920x1080@50.00")
        self.assertEqual(self.api.player.quits, 1)
        self.assertEqual(self.wanted(), {"mode": "auto", "trial": {"mode": "1920x1080@50.00", "boot": BOOT}})
        self.assertEqual(self.settings.data["screen"], {"mode": "auto"}, "nothing is saved while it is tried")
        self.assertEqual(self.timers[0].seconds, S.START_SECONDS)
        self.assertTrue(self.timers[0].cancelled, "the count from the tap gave way to the count from the new player")
        self.assertEqual(st["pending"]["state"], "waiting", "the stand-in player is back at once, so the count runs")
        self.assertEqual(st["pending"]["seconds_left"], 15)
        self.assertEqual(st["used"], "1920x1080@50.00")
        self.assertEqual(self.timers[-1].seconds, 15)
        self.later(14)
        self.assertFalse(self.timers[-1].fn(), "not yet")
        self.assertEqual(self.screen.state()["pending"]["seconds_left"], 1)
        self.later(1)
        self.assertTrue(self.timers[-1].fn())
        self.assertIsNone(self.screen.pending)
        self.assertEqual(self.wanted(), {"mode": "auto"})
        self.assertEqual(self.api.player.quits, 2, "the player was started again with the old mode")
        self.assertEqual(self.screen.report()["used"], "1920x1080@60.00")
        self.assertEqual(self.screen.note, "Nobody kept 1920 x 1080 at 50 Hz, so it went back by itself.")

    def test_the_15_seconds_begin_when_the_new_player_is_up_not_at_the_tap(self):
        player = self.api.player

        def slow_quit():                          # the service needs a few seconds to start the new one
            player.quits += 1
            player.pid += 1
        player.quit = slow_quit
        self.screen.choose("1920x1080@50.00")
        self.assertEqual(self.screen.state()["pending"]["state"], "starting")
        self.later(6)
        self.player_started()
        self.assertEqual(self.screen.tick(), "counting")
        st = self.screen.state()["pending"]
        self.assertEqual((st["state"], st["seconds_left"]), ("waiting", 15))
        self.later(10)
        self.assertFalse(self.timers[-1].fn(), "16 seconds after the tap, 10 after the picture: not yet")
        self.later(5)
        self.assertTrue(self.timers[-1].fn())

    def test_kept_it_is_saved_and_stays(self):
        self.screen.choose("1920x1080@50.00")
        st = self.screen.confirm()
        self.assertIsNone(st["pending"])
        self.assertEqual(self.settings.data["screen"], {"mode": "1920x1080@50.00"})
        self.assertEqual(Settings(self.settings.path).load()["screen"], {"mode": "1920x1080@50.00"})
        self.assertEqual(self.wanted(), {"mode": "1920x1080@50.00"})
        self.assertTrue(self.timers[-1].cancelled)
        self.assertEqual(self.api.player.quits, 1, "keeping it restarts nothing")
        self.later(60)
        self.assertFalse(self.timers[-1].fn())
        self.assertEqual(self.settings.data["screen"], {"mode": "1920x1080@50.00"})

    def test_go_back_now(self):
        self.screen.choose("1280x720@60.00")
        self.screen.revert()
        self.assertEqual((self.wanted(), self.api.player.quits), ({"mode": "auto"}, 2))
        self.assertEqual(self.screen.revert()["pending"], None, "twice is nothing")
        self.assertEqual(self.api.player.quits, 2)

    def test_a_player_that_does_not_come_back_goes_back_after_START_SECONDS(self):
        self.api.player.quit = lambda: setattr(self.api.player, "quits", self.api.player.quits + 1)    # no new player
        self.screen.choose("1280x720@60.00")
        self.assertEqual(self.screen.state()["pending"]["state"], "starting")
        with self.assertRaises(S.ScreenError) as e:
            self.screen.confirm()
        self.assertEqual(e.exception.status, 409, "nobody can keep what nobody has seen")
        self.later(S.START_SECONDS - 5)
        self.assertFalse(self.timers[-1].fn())
        self.later(5)
        self.assertTrue(self.timers[-1].fn())
        self.assertEqual(self.wanted(), {"mode": "auto"})

    # -- the review of #139 ------------------------------------------------------------------------------------------
    def test_m1_a_pipe_a_link_a_folder_or_a_huge_file_is_no_report_and_never_waits(self):
        import threading
        import time as _time
        rpath = os.path.join(self.pdir, S.REPORT)
        good = S.read_json(rpath)
        self.assertTrue(good)
        for make in ("fifo", "link", "folder", "huge"):
            os.unlink(rpath) if not os.path.isdir(rpath) or os.path.islink(rpath) else os.rmdir(rpath)
            if make == "fifo":
                os.mkfifo(rpath)
            elif make == "link":
                other = os.path.join(self.tmp, "elsewhere.json")
                S.write_json(other, dict(good))
                os.symlink(other, rpath)
            elif make == "folder":
                os.mkdir(rpath)
            else:
                with open(rpath, "w") as f:
                    f.write('{"why": "' + "x" * (S.MAX_FILE + 10) + '"}')
            self.screen._report_cache = (None, None)
            out = {}
            t = threading.Thread(target=lambda: out.update(rep=self.screen.report(), brief=self.screen.brief(),
                                                            raw=S.read_json(rpath)), daemon=True)
            started = _time.monotonic()
            t.start()
            t.join(2.0)
            self.assertFalse(t.is_alive(), "%s: the read waited (a stuck thread for every status poll)" % make)
            self.assertLess(_time.monotonic() - started, 2.0)
            self.assertEqual((out["rep"], out["raw"]), (None, {}), make)
            self.assertEqual(out["brief"]["used"], None, make)
        if os.path.isdir(rpath):
            os.rmdir(rpath)
        else:
            os.unlink(rpath)

    def test_l1_keep_and_the_timer_are_one_step_in_either_order(self):
        import threading
        self.screen.choose("1920x1080@50.00")
        self.later(20)                                  # the 15 seconds are over: the timer may fire at any moment
        timer = self.timers[-1].fn
        real_save, fired = self.settings.save, []

        def save_while_the_timer_fires():               # the timer's thread comes in the middle of Keep's save
            t = threading.Thread(target=lambda: fired.append(timer()), daemon=True)
            t.start()
            t.join(0.3)
            real_save()
            self.later(0)
            return None
        with mock.patch.object(self.settings, "save", side_effect=save_while_the_timer_fires):
            st = self.screen.confirm()
        for _ in range(50):
            if fired:
                break
            import time as _time
            _time.sleep(0.02)
        self.assertEqual(fired, [False], "the timer found nothing to take back once Keep was done")
        self.assertIsNone(st["pending"])
        self.assertEqual((self.settings.data["screen"], self.wanted()), ({"mode": "1920x1080@50.00"}, {"mode": "1920x1080@50.00"}))
        self.assertEqual(self.api.player.quits, 1, "kept: the player was not sent back")
        # the other order: the timer first, then Keep is refused and nothing is saved
        self.screen.choose("1280x720@60.00")
        self.later(20)
        self.assertTrue(self.timers[-1].fn())
        with self.assertRaises(S.ScreenError) as e:
            self.screen.confirm()
        self.assertEqual(e.exception.status, 409)
        self.assertEqual((self.settings.data["screen"], self.wanted()), ({"mode": "1920x1080@50.00"}, {"mode": "1920x1080@50.00"}))

    def test_l2_two_threads_looking_at_a_player_restart_it_once(self):
        import threading
        self.api.player.vo = ""
        pid = self.api.player.pid
        self.screen.tick(pid)
        self.later(S.SCREEN_GRACE)
        gate = threading.Barrier(2, timeout=1.0)
        clock = self.screen._clock

        def meeting_clock():                            # both threads reach the look before either has claimed it
            if threading.current_thread().name.startswith("look"):
                try:
                    gate.wait()
                except threading.BrokenBarrierError:
                    pass
            return clock()
        self.screen._clock = meeting_clock
        quits = []
        self.api.player.quit = lambda: quits.append(1)

        def both_look():
            threads = [threading.Thread(target=self.screen.tick, args=(pid,), name="look%d" % i, daemon=True) for i in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(5)
        both_look()
        self.assertEqual(sum("has no screen" in line for line in self.lines), 1, "one look")
        self.assertEqual(len(quits), 0, "the first failure waits for the screen to settle")
        self.later(S.SETTLE_SECONDS)
        both_look()
        self.assertEqual(len(quits), 1, "one second try, not two")
        self.assertEqual(sum("has no screen" in line for line in self.lines), 1, "and still one look")
        self.assertEqual([n for n in os.listdir(self.state) if n.endswith(".tmp")], [], "no temp file left")

    def test_two_threads_writing_the_wanted_file_at_once_both_succeed(self):
        import threading
        errors, path = [], os.path.join(self.state, S.WANTED)

        def write(n):
            for i in range(200):
                try:
                    S.write_json(path, {"mode": "auto", "n": n, "i": i})
                except OSError as e:
                    errors.append(e)
        threads = [threading.Thread(target=write, args=(n,), daemon=True) for n in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        self.assertEqual(errors, [])
        self.assertEqual([n for n in os.listdir(self.state) if n.endswith(".tmp")], [])
        self.assertEqual(oct(os.stat(path).st_mode & 0o777), "0o640")

    def test_l3_a_word_with_the_player_that_failed_is_not_known_yet(self):
        self.api.player.vo = PlayerError("ipc error: [Errno 104] Connection reset by peer")
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertIsNone(self.screen.tick())
        self.assertEqual((self.api.player.quits, self.wanted().get("skip")), (0, None), "no skip for a hiccup")
        self.api.player.vo = PlayerError("no reply from mpv")
        self.later(2)
        self.assertIsNone(self.screen.tick())
        self.api.player.vo = "gpu"
        self.later(2)
        self.assertIsNone(self.screen.tick(), "asked again and answered")
        self.assertEqual(self.api.player.quits, 0)
        self.assertEqual(self.screen._has_screen(), True)
        self.api.player.vo = ""
        self.assertIs(self.screen._has_screen(), False, "mpv's own answer: no output")

    def test_l4_a_setting_of_the_wrong_kind_is_automatic_and_the_status_answers(self):
        for value in ("1280x720@60.00", ["x"], 7, None, {"mode": 5}):
            self.settings.data["screen"] = value
            self.assertEqual(self.screen.saved(), "auto", value)
            self.assertEqual(self.screen.brief()["asked"], "auto", value)

    def test_what_may_be_chosen(self):
        for bad, status in (("1920x1080@60", 400), ("1920x1080", 400), ("", 400), (None, 400), ("1920x1080@61.00", 409)):
            with self.assertRaises(S.ScreenError) as e:
                self.screen.choose(bad)
            self.assertEqual(e.exception.status, status, bad)
        self.assertIsNone(self.screen.choose("auto")["pending"], "what is saved already is no change")
        self.screen.choose("1280x720@50.00")
        with self.assertRaises(S.ScreenError):
            self.screen.choose("1280x720@60.00")
        self.assertEqual(self.api.player.quits, 1)

    def test_a_mode_that_gives_no_screen_twice_is_started_again_with_the_screens_own(self):
        self.api.player.vo = ""
        self.assertIsNone(self.screen.tick())                   # first sight
        self.later(S.SCREEN_GRACE - 1)
        self.assertIsNone(self.screen.tick(), "it is given time")
        self.later(1)
        self.assertEqual(self.screen.tick(), "waiting", "the first failure is not a verdict: the screen may be waking up")
        self.assertNotIn("skip", self.wanted(), "nothing barred yet")
        self.later(S.SETTLE_SECONDS)
        self.assertEqual(self.screen.tick(), "again")
        self.assertEqual(self.api.player.quits, 1)
        self.assertEqual(S.screen_args(self.screen.report()), DecideTest.PI_ARGS, "the same arguments once more")
        self.assertIsNone(self.screen.tick())                   # the second player, first sight
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "own mode")
        self.assertEqual(self.wanted(), {"mode": "auto", "skip": [{"mode": "1920x1080@60.00", "boot": BOOT, "args": DecideTest.PI_ARGS}]})
        self.assertEqual(self.api.player.quits, 2)
        rep = self.screen.report()
        self.assertEqual((rep["used"], rep["arg"]), (None, None))
        self.assertIn("did not start on this screen", rep["why"])
        self.assertIn("did not start on this screen; the player was started with the screen's own mode", self.screen.note)
        self.later(60)
        self.assertIsNone(self.screen.tick(), "a player with no --drm-mode is not restarted")
        self.assertEqual(self.api.player.quits, 2, "no loop")

    def test_a_projector_that_wakes_up_late_gets_its_mode_on_the_second_try(self):
        """The X27 (2026-10-21): just after it came on, the mode did not start and the box fell back to the screen's own
        mode for the whole boot, though the mode was fine a moment later. A fake that fails the first try only."""
        self.api.player.vo = ""                                 # the first player: the projector is still warming up
        self.api.player.next_vo = "gpu"                         # the next one has its screen
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "waiting")
        brief = self.screen.brief()
        self.assertEqual(brief["used"], None, "no screen: nothing is in use, the status must not say the mode is")
        self.assertIn("1920 x 1080 at 60 Hz did not start yet; it is tried once more when the screen keeps still", brief["why"])
        self.assertEqual(self.screen.state()["used"], None)
        # the projector settles: its list of modes appears, then changes once more, then keeps still
        for modes in (["1024x768"], ["1920x1080", "1024x768"]):
            self.layout = [dict(self.layout[0], modes=modes)] + self.layout[1:]
            self.later(S.SETTLE_SECONDS - 1)
            self.assertEqual(self.screen.tick(), "waiting", "the screen is still changing")
        self.assertEqual(self.api.player.quits, 0)
        self.later(S.SETTLE_SECONDS)
        self.assertEqual(self.screen.tick(), "again")
        self.assertEqual(self.api.player.quits, 1)
        self.assertIn("is being tried once more", self.screen.brief()["why"])
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertIsNone(self.screen.tick(), "the second player has its screen")
        self.assertNotIn("skip", self.wanted(), "the mode is not barred for the boot")
        brief = self.screen.brief()
        self.assertEqual((brief["used"], brief["why"]), ("1920x1080@60.00", ""), "the status says what is true now")
        self.assertEqual(self.screen.note, "1920 x 1080 at 60 Hz started on the second try.")
        self.later(60)
        self.assertIsNone(self.screen.tick())
        self.assertEqual(self.api.player.quits, 1, "no loop")

    def warm_up(self):
        """A player whose first start meets a projector still warming up: no screen, the wait, the second try."""
        self.api.player.vo, self.api.player.next_vo = "", "gpu"
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "waiting")
        self.later(S.SETTLE_SECONDS)
        self.assertEqual(self.screen.tick(), "again")
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertIsNone(self.screen.tick())

    def test_the_first_failure_says_it_once_and_puts_nothing_stale_on_the_page(self):
        # the review of #164 (Low 4): the status says why; the note is for results only
        self.screen.note = ""
        self.api.player.vo = ""
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "waiting")
        st = self.screen.state()
        self.assertIn("did not start yet", st["why"])
        self.assertEqual(st["note"], "", "not the same sentence twice")

    def test_a_mode_chosen_during_the_wait_is_not_spoken_of_as_the_one_that_waited(self):
        # the review of #164 (Medium 1): 1920 x 1080 fails at boot, the wait starts, the Owner tries 2560 x 1440
        self.api.player.vo, self.api.player.next_vo = "", "gpu"
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "waiting")
        self.screen.choose("2560x1440@74.97")
        self.assertEqual(self.screen.report()["used"], "2560x1440@74.97")
        self.assertNotIn("1920 x 1080", self.screen.brief()["why"], "the status speaks of what is tried now")
        self.assertEqual(self.screen.state()["used"], "2560x1440@74.97")
        self.later(S.SCREEN_GRACE)
        self.screen.tick()
        self.assertNotIn("second try", self.screen.note, "the mode that came up is not the one that waited")
        self.later(S.SETTLE_MAX)
        self.screen.tick()
        self.assertEqual(self.api.player.quits, 1, "no second try of 1920 x 1080 behind the Owner's back")

    def test_a_second_warm_up_in_the_same_boot_gets_its_own_second_try(self):
        # the review of #164 (Medium 2): the X27 is switched off and on again between shows
        self.warm_up()
        self.assertEqual(self.api.player.quits, 1)
        self.api.player.vo = ""                                 # a later start meets the projector warming up again
        self.api.player.quit()
        self.warm_up()
        self.assertEqual(self.api.player.quits, 3, "the restart, and one second try")
        self.assertNotIn("skip", self.wanted(), "a good second try never bars the mode")
        self.assertEqual(self.screen.note, "1920 x 1080 at 60 Hz started on the second try.")

    def test_a_screen_that_never_keeps_still_is_tried_again_after_settle_max(self):
        self.api.player.vo = ""
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "waiting")
        start = self.now[0]
        n = 0
        while self.now[0] - start < S.SETTLE_MAX - 1:
            n += 1
            self.layout = [dict(self.layout[0], status="disconnected" if n % 2 else "connected")] + self.layout[1:]
            self.later(1)
            self.assertEqual(self.screen.tick(), "waiting")
        self.later(1)
        self.layout = connected()                               # as it is when the player starts again
        self.assertEqual(self.screen.tick(), "again", "a bound: it is tried once more anyway")
        why = self.screen.brief()["why"]                        # the review of #164 (Low 3): it timed out, it did not settle
        self.assertIn("after 30 seconds in which the screen did not keep still", why)
        self.assertNotIn("settled", why)

    def give_no_screen_until_restarted(self):
        """A player that never gets a screen: the first look waits for the screen to settle and tries the same
        arguments once more; the second gives the verdict."""
        self.api.player.vo = ""
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        did = self.screen.tick()
        if did != "waiting":
            return did
        self.later(S.SETTLE_SECONDS)
        self.assertEqual(self.screen.tick(), "again")
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        return self.screen.tick()

    def test_new_arguments_are_tried_after_a_skip_of_other_ones_and_each_set_once(self):
        """D92, the test Pi (2026-10-16): arguments that gave no screen, then a release that passes others, same boot."""
        self.layout = sysfs((0, "HDMI-A-1", "connected"))          # the first arguments: card0
        self.api.player.quit()
        self.assertEqual(self.give_no_screen_until_restarted(), "own mode")
        first = ["--drm-device=/dev/dri/card0", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00"]
        self.assertEqual(self.wanted()["skip"], [{"mode": "1920x1080@60.00", "boot": BOOT, "args": first}])
        self.assertEqual(self.screen.report()["arg"], None)
        self.layout = connected()                                   # the fix is deployed and the player restarted
        self.api.player.quit()
        rep = self.screen.report()
        self.assertEqual(S.screen_args(rep), DecideTest.PI_ARGS, "the corrected arguments are tried in the same boot")
        self.assertEqual(rep["why"], "")
        quits = self.api.player.quits
        self.assertEqual(self.give_no_screen_until_restarted(), "own mode", "these give no screen either")
        self.assertEqual([s["args"] for s in self.wanted()["skip"]], [first, DecideTest.PI_ARGS], "both kept")
        self.assertEqual(self.api.player.quits, quits + 2, "the second try and the restart with the screen's own mode")
        self.api.player.quit()                                      # any later start of the player in this boot
        self.assertEqual((self.screen.report()["arg"], self.screen.report()["used"]), (None, None), "the same arguments stay barred")
        self.later(60)
        self.assertIsNone(self.screen.tick())
        self.assertEqual(self.api.player.quits, quits + 3, "no loop")

    def test_two_sets_that_alternate_cost_one_dark_start_each_and_a_new_boot_clears_them(self):
        """The review of #141 (Low): the card flaps between starts (a second output), so the arguments go A, B, A."""
        a, b = sysfs((0, "HDMI-A-1", "connected")), connected()
        dark = 0
        for layout in (a, b, a, b, a, b):
            self.layout = layout
            self.api.player.quit()
            if self.screen.report()["arg"]:
                self.assertEqual(self.give_no_screen_until_restarted(), "own mode")
                dark += 1
            self.later(60)
            self.assertIsNone(self.screen.tick())
        self.assertEqual(dark, 2, "one try each, then both stay barred")
        self.assertEqual(len(self.wanted()["skip"]), 2)
        self.boot = "next-boot"                                      # the box restarted: tried again, the old list goes
        self.api.player.quit()
        self.assertEqual(S.screen_args(self.screen.report()), DecideTest.PI_ARGS)
        self.assertEqual(self.give_no_screen_until_restarted(), "own mode")
        self.assertEqual(self.wanted()["skip"], [{"mode": "1920x1080@60.00", "boot": "next-boot", "args": DecideTest.PI_ARGS}])

    def test_a_skip_of_the_old_shape_costs_one_more_try_and_no_loop(self):
        S.write_json(os.path.join(self.state, S.WANTED), {"mode": "auto", "skip": {"mode": "1920x1080@60.00", "boot": BOOT}})
        self.api.player.quit()
        self.assertEqual(S.screen_args(self.screen.report()), DecideTest.PI_ARGS, "the old skip is not honoured")
        self.assertEqual(self.give_no_screen_until_restarted(), "own mode")
        self.assertEqual([s["args"] for s in self.wanted()["skip"]], [DecideTest.PI_ARGS], "the old one is gone, the new one kept")
        self.api.player.quit()
        self.assertEqual(self.screen.report()["arg"], None)
        self.later(60)
        self.assertIsNone(self.screen.tick())
        self.assertEqual(self.api.player.quits, 4, "two by the test, two by the look (the second try, then its own mode): no loop")

    def test_a_tried_mode_that_gives_no_screen_goes_back(self):
        self.screen.choose("1280x720@60.00")
        self.api.player.vo = ""
        self.later(S.SCREEN_GRACE)
        self.assertEqual(self.screen.tick(), "reverted")
        self.assertEqual(self.wanted(), {"mode": "auto"})
        self.assertIn("did not start on this screen, so it went back", self.screen.note)

    def test_a_player_with_a_screen_is_looked_at_once(self):
        self.screen.tick()
        self.later(S.SCREEN_GRACE)
        self.assertIsNone(self.screen.tick())
        self.api.player.vo = ""
        self.later(60)
        self.assertIsNone(self.screen.tick())
        self.assertEqual(self.api.player.quits, 0)

    def test_the_panels_start_writes_the_setting_and_takes_back_a_try_of_this_boot(self):
        self.settings.data["screen"] = {"mode": "1280x720@60.00"}
        self.assertFalse(self.screen.start())
        self.assertEqual(self.wanted(), {"mode": "1280x720@60.00"})
        S.write_json(os.path.join(self.state, S.WANTED), {"mode": "1280x720@60.00", "trial": {"mode": "1920x1080@50.00", "boot": BOOT}})
        self.assertTrue(self.screen.start())
        self.assertEqual((self.wanted(), self.api.player.quits), ({"mode": "1280x720@60.00"}, 1))
        S.write_json(os.path.join(self.state, S.WANTED), {"mode": "1280x720@60.00", "trial": {"mode": "1920x1080@50.00", "boot": "before"}})
        self.assertFalse(self.screen.start(), "after a restart of the box the player never took it: nothing to restart")
        self.assertEqual((self.wanted(), self.api.player.quits), ({"mode": "1280x720@60.00"}, 1))
        self.settings.data["screen"] = {"mode": "nonsense"}
        self.screen.start()
        self.assertEqual(self.wanted(), {"mode": "auto"}, "a damaged setting is Automatic")

    def test_after_an_import_or_a_reset_the_player_follows_the_settings(self):
        self.screen.sync()
        self.assertEqual(self.api.player.quits, 0)
        self.settings.data["screen"] = {"mode": "1280x720@60.00"}
        self.screen.sync()
        self.assertEqual((self.wanted(), self.api.player.quits), ({"mode": "1280x720@60.00"}, 1))

    def test_the_report_is_read_as_coming_from_a_less_trusted_account(self):
        S.write_json(os.path.join(self.pdir, S.REPORT), {
            "used": "<b>", "arg": "--drm-mode=1x1;reboot", "why": "<script>x</script> ${pid}", "pid": True,
            "modes": [{"text": "1920x1080@60.00", "index": 0}, {"text": "evil", "index": 1}, "x", {"text": "1x1@1.00", "index": "0"}] + [{"text": "1920x1080@60.00", "index": 0}] * 100})
        rep = self.screen.report()
        self.assertEqual((rep["used"], rep["arg"], rep["pid"]), (None, None, None))
        self.assertEqual(rep["why"], "scriptx/script pid")
        self.assertEqual(len(rep["modes"]), S.MAX_MODES - 3, "of the first MAX_MODES, the three that are not modes are dropped")
        with open(os.path.join(self.pdir, S.REPORT), "w") as f:
            f.write("[" * 100000)
        self.assertIsNone(self.screen.report())

    def test_the_words_over_the_test_pattern(self):
        self.api.player.path = S.pattern_url((1920, 1080))
        self.screen.watch(self.api.player.pid)
        self.assertEqual(self.api.player.texts[-1], ("Screen output: 1920 x 1080 at 60 Hz (Automatic)", S.PATTERN_WORDS_MS))
        self.api.access_on_screen = lambda: True
        n = len(self.api.player.texts)
        self.screen.watch(self.api.player.pid)
        self.assertEqual(len(self.api.player.texts), n, "never over a code someone asked to have on the display")
        self.api.player.path = "/media/a.mp4"
        self.api.access_on_screen = lambda: False
        self.screen.watch(self.api.player.pid)
        self.assertEqual(len(self.api.player.texts), n)


class PatternTest(unittest.TestCase):
    def test_the_pattern_is_at_the_screens_size_with_a_grid_and_a_border(self):
        self.assertEqual(S.pattern_url((1024, 768)),
                         "av://lavfi:smptehdbars=size=1024x768:rate=25,drawgrid=w=64:h=64:t=1:c=white@0.8,drawbox=x=0:y=0:w=1024:h=768:t=1:c=red")
        self.assertTrue(S.pattern_url((1920, 1080)).startswith(S.PATTERN_PREFIX))
        for bad in ((0, 0), ("1920", 1080), (1920.5, 1080), (99999, 10)):
            with self.assertRaises(ValueError):
                S.pattern_url(bad)

    def test_the_words(self):
        self.assertEqual(S.pattern_text({"used": "1024x768@60.00", "asked": "auto"}), "Screen output: 1024 x 768 at 60 Hz (Automatic)")
        self.assertEqual(S.pattern_text({"used": "1920x1080@50.00", "asked": "1920x1080@50.00", "trial": True}),
                         "Screen output: 1920 x 1080 at 50 Hz (being tried)")
        self.assertEqual(S.pattern_text({"used": None, "asked": "1280x720@60.00"}, {"width": 2560, "height": 1440, "hz": 74.97}),
                         "Screen output: 2560 x 1440 at 74.97 Hz (chosen by hand)")


@unittest.skipUnless(shutil.which("mpv"), "no mpv here (CI has it)")
class RealMpvTest(unittest.TestCase):
    """The texts against a real mpv (CI: Ubuntu's 0.37; the ndi-mpv job's own step: Debian's 0.40, the Pi's)."""

    def mpv(self, *args):
        return subprocess.run(["mpv", "--no-config", "--vo=null", "--ao=null", "--frames=2", "--msg-level=all=error"] + list(args),
                              capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)

    def test_mpv_takes_the_drm_mode_text_and_refuses_a_wrong_one(self):
        ok = self.mpv("--drm-mode=1920x1080@60.00", "av://lavfi:color=c=black:size=64x64:rate=25")
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(self.mpv("--drm-mode=1", "av://lavfi:color=c=black:size=64x64:rate=25").returncode, 0)
        bad = self.mpv("--drm-mode=1920x1080@sixty", "av://lavfi:color=c=black:size=64x64:rate=25")
        self.assertNotEqual(bad.returncode, 0, "mpv checks the text: the test above means something")
        both = self.mpv("--drm-device=/dev/dri/card1", "--drm-connector=HDMI-A-1", "--drm-mode=1920x1080@60.00", "av://lavfi:color=c=black:size=64x64:rate=25")
        self.assertEqual(both.returncode, 0, both.stderr)          # the connector with its card (L5) is an option mpv takes

    def test_mpv_opens_the_test_pattern_graph(self):
        r = self.mpv(S.pattern_url((1024, 768)))
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_the_help_list_parses_or_is_empty(self):
        """No screen in CI: mpv lists nothing (or says it cannot open a card). It must not hang or crash the parser."""
        screens, problem = S.list_modes()
        self.assertIsInstance(screens, list)
        self.assertIsInstance(problem, str)


W, H = 2560, 1440


class MappingTest(unittest.TestCase):
    """D28 and D58 meet D90: a mapping made on the 1440p monitor, after the mode changes to 1080p (the same shape)
    and to 1024 x 768 (another shape)."""

    def setUp(self):
        from tests.test_mapper import EngineTest
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        self.settings = Settings(os.path.join(tmp, "settings.json"))
        self.settings.load()
        self.size = [W, H]
        outer = self

        class Player(EngineTest.Player):
            def osd_size(self):
                return tuple(outer.size)

        class Api:
            pass
        self.api = Api()
        self.api.settings, self.api.player, self.api.registry = self.settings, Player(tmp), EngineTest.Registry()
        self.e = M.Engine(self.api, log=lambda *_: None)
        self.e.handle({"action": "add", "type": "quad"})
        sid = self.e.state()["surfaces"][0]["id"]
        verts = [[100, 100], [2460, 100], [2460, 1340], [100, 1340]]
        for i, (x, y) in enumerate(verts):
            self.e.handle({"action": "place", "id": sid, "corner": i, "target": "screen", "x": x, "y": y})
        self.assertEqual(self.settings.data["mapper"]["screen"], [W, H])

    def test_to_1080p_the_points_scale_and_nothing_is_said(self):
        self.size = [1920, 1080]
        st = self.e.state()
        self.assertEqual(st["surfaces"][0]["vertices"], [[75, 75], [1845, 75], [1845, 1005], [75, 1005]])
        self.assertEqual((st["screen"], st["made_at"], st["reshaped"]), ([1920, 1080], [W, H], False))

    def test_to_1024x768_each_axis_on_its_own_and_the_page_asks_for_a_look(self):
        self.size = [1024, 768]
        st = self.e.state()
        self.assertEqual(st["surfaces"][0]["vertices"], [[40, 53.3333], [984, 53.3333], [984, 714.6667], [40, 714.6667]])
        self.assertTrue(st["reshaped"])
        self.size = [W, H]
        self.assertEqual(self.e.state()["surfaces"][0]["vertices"][1], [2460, 100], "and back, where it was")
        self.size = [1024, 768]
        sid = st["surfaces"][0]["id"]
        st = self.e.handle({"action": "move", "id": sid, "corner": 0, "dx": 1, "dy": 0})
        self.assertEqual((st["made_at"], st["reshaped"]), ([1024, 768], False), "a change made on this screen is made at this size")

    def test_the_shape_rule(self):
        self.assertFalse(M.shape_changed((2560, 1440), (1920, 1080)))
        self.assertFalse(M.shape_changed((1920, 1200), (1680, 1050)))
        self.assertTrue(M.shape_changed((1920, 1080), (1024, 768)))
        self.assertTrue(M.shape_changed((1920, 1080), (1920, 1200)))
        self.assertFalse(M.shape_changed(None, (1920, 1080)))


# The release before D90, by its commit (master at 33e7eb4, the merge of #137). An older release is named by a commit,
# never by a branch (see tests/test_ndi_pads.py).
BEFORE = "33e7eb419eb1b26b08618dd54b3e1481d4b60f0e"


class RollbackTest(unittest.TestCase):
    def test_the_release_before_loads_the_file_keeps_the_setting_and_maps_as_it_did(self):
        try:
            full = subprocess.run(["git", "-C", REPO, "rev-parse", "--verify", "-q", BEFORE + "^{commit}"], check=True,
                                  capture_output=True, text=True).stdout.strip()
        except (OSError, subprocess.CalledProcessError):
            self.skipTest("no %s here to read the older release from" % BEFORE)
        old = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, old, True)
        tar = subprocess.run(["git", "-C", REPO, "archive", full, "pvj"], check=True, capture_output=True).stdout
        subprocess.run(["tar", "-x", "-C", old], input=tar, check=True)
        self.assertFalse(os.path.exists(os.path.join(old, "pvj", "screenmode.py")), "the release before D90")
        s = Settings(os.path.join(old, "settings.json"))
        s.load()
        s.data["screen"] = {"mode": "1024x768@60.00"}
        s.data["mapper"] = {"on": True, "screen": [2560, 1440], "sets": {},
                            "surfaces": M.validate_mapping({"surfaces": [M.default_surface("quad", 2560, 1440)]})}
        s.save()
        script = r'''
import json, sys
from pvj.settings import Settings
from pvj import mapper
s = Settings(sys.argv[1])
s.load()
moved = mapper.scaled(s.data["mapper"]["surfaces"], s.data["mapper"]["screen"], (1024, 768))
s.data["mix"] = {"transition": "dip", "duration": 2.0}
s.save()
print(json.dumps({"schema": s.data["schema"], "moved": moved[0]["vertices"]}))
'''
        run = subprocess.run([sys.executable, "-c", script, s.path], cwd=old, capture_output=True, text=True,
                             env=dict(os.environ, PYTHONPATH=old))
        self.assertEqual(run.returncode, 0, run.stderr)
        out = json.loads(run.stdout.strip().splitlines()[-1])
        self.assertEqual(out["schema"], s.data["schema"])
        self.assertEqual(out["moved"], M.scaled(s.data["mapper"]["surfaces"], [2560, 1440], (1024, 768))[0]["vertices"])
        with open(s.path) as f:
            kept = json.load(f)
        self.assertEqual(kept["screen"], {"mode": "1024x768@60.00"}, "the older release kept what it does not know")
        again = Settings(s.path)
        again.load()
        self.assertEqual(again.data["screen"], {"mode": "1024x768@60.00"})


if __name__ == "__main__":
    unittest.main()
