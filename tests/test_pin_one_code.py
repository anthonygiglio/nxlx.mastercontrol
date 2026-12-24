# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""One code shape (D173): every new Owner PIN has 6 digits, a 4-digit PIN of an older release still pairs until the
next new PIN, the PIN and the live 6-digit codes never share digits, and guessing is throttled exactly as before."""
import os
import shutil
import tempfile
import threading
import unittest
from unittest import mock

from mctl import auth
from mctl.auth import Auth, AuthError
from mctl.settings import Settings
import tests        # noqa: F401  (the run's own temp folder, however this module is started)
from tests.test_auth import Clock


class Draws:
    """secrets.randbelow as a list of answers, then the real one: forces the digits a PIN or a code is drawn with."""
    def __init__(self, *answers):
        self.answers = list(answers)
        self.real = auth.secrets.randbelow

    def __call__(self, n):
        return self.answers.pop(0) if self.answers else self.real(n)


class PinOneCodeTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.settings = Settings(os.path.join(self.dir, "s.json"))
        self.settings.load()
        self.clock = Clock()
        self.auth = Auth(self.settings, clock=self.clock, now=self.clock)
        self.pin = self.auth.current_pin

    def wrong6(self):
        return "000000" if self.pin != "000000" else "111111"

    # --- the length of a new PIN ---------------------------------------------------------------
    def test_every_new_pin_has_six_digits(self):
        self.assertEqual(auth.PIN_LENGTH, 6)
        self.assertRegex(self.pin, r"^[0-9]{6}$", "first start")
        self.assertRegex(self.auth.rotate_pin(), r"^[0-9]{6}$", "New PIN, and the recovery stick's fresh PIN")
        s2 = Settings(self.settings.path)
        s2.load()
        self.assertRegex(Auth(s2, rotate_on_start=True).current_pin, r"^[0-9]{6}$", "every start of the panel")
        with mock.patch.object(auth.secrets, "randbelow", Draws(7)):
            self.assertEqual(auth.generate_pin(), "000007", "leading zeros are kept")

    def test_a_four_digit_pin_still_pairs_until_the_next_new_pin(self):
        self.auth.set_pin("0042")                 # what a node upgraded from an older release holds
        token, dev = self.auth.pair("0042", "older PIN", "c")
        self.assertEqual(dev["role"], "full")
        self.assertTrue(self.auth.authenticate(token))
        s2 = Settings(self.settings.path)
        s2.load()
        kept = Auth(s2)                           # a run that makes no new PIN keeps the 4-digit one
        self.assertIsNone(kept.current_pin)
        self.assertEqual(kept.pair("0042", "again", "c2")[1]["role"], "full")
        new = self.auth.rotate_pin()
        self.assertEqual(len(new), 6)
        with self.assertRaises(AuthError):
            self.auth.pair("0042", "late", "c3")
        self.assertEqual(self.auth.pair(new, "six", "c4")[1]["role"], "full")
        self.assertTrue(self.auth.authenticate(token), "paired devices stay paired")

    def test_both_lengths_pair_and_other_shapes_never_do(self):
        self.assertEqual(self.auth.pair(self.pin, "six", "a")[1]["role"], "full")
        self.auth.set_pin("9301")
        self.assertEqual(self.auth.pair("9301", "four", "b")[1]["role"], "full")
        for bad in ("12", "12345", "1234567", "abcd", "９３０１", " 9301", "9301 "):
            with self.assertRaises(AuthError, msg=bad):
                self.auth.set_pin(bad)
            with self.assertRaises(AuthError, msg=bad):
                self.auth.pair(bad, "x", "bad-%r" % bad)
            self.clock.t += auth.PER_CLIENT_WINDOW + 1

    # --- the PIN and the codes never share digits ------------------------------------------------
    def test_a_new_join_code_is_never_the_pin(self):
        pin = int(self.pin)
        with mock.patch.object(auth.secrets, "randbelow", Draws(pin, pin, 123456 if pin != 123456 else 654321)):
            code = self.auth.create_join("view")
        self.assertNotEqual(code, self.pin)
        self.assertEqual(self.auth.pair(self.pin, "owner", "c")[1]["role"], "full", "the PIN still pairs an Owner")
        self.assertEqual(self.auth.pair(code, "guest", "c")[1]["role"], "view")

    def test_a_new_join_code_is_never_the_pin_when_this_run_knows_only_its_hash(self):
        s2 = Settings(self.settings.path)
        s2.load()
        a2 = Auth(s2, clock=self.clock, now=self.clock)
        self.assertIsNone(a2.current_pin)
        pin = int(self.pin)
        with mock.patch.object(auth.secrets, "randbelow", Draws(pin, 222222 if pin != 222222 else 333333)):
            code = a2.create_join("live")
        self.assertNotEqual(code, self.pin)

    def test_a_controller_code_is_never_the_pin(self):
        with self.settings.lock:
            self.settings.data["controller_code"] = {"enabled": True, "owner": True}
        pin = int(self.pin)
        with mock.patch.object(auth.secrets, "randbelow", Draws(pin, 444444 if pin != 444444 else 555555)):
            self.auth.create_controller_code("join")
        self.assertNotEqual(self.auth.controller_digits()[1], self.pin)

    def test_a_new_pin_is_never_a_live_code(self):
        code = self.auth.create_join("view")
        with self.settings.lock:
            self.settings.data["controller_code"] = {"enabled": True}
        self.auth.create_controller_code("join")
        shown = self.auth.controller_digits()[1]
        other = 777777 if int(code) != 777777 and int(shown) != 777777 else 888888
        with mock.patch.object(auth.secrets, "randbelow", Draws(int(code), int(shown), other)):
            new = self.auth.rotate_pin()
        self.assertEqual(new, "%06d" % other)
        self.assertEqual(self.auth.pair(code, "guest", "c")[1]["role"], "view", "the code keeps its meaning")
        with self.assertRaises(AuthError):
            self.auth.set_pin(code)               # a PIN chosen by hand cannot be a live code either

    # --- guessing: exactly as strong as before ---------------------------------------------------
    def test_the_limits_are_those_of_before(self):
        self.assertEqual((auth.PER_CLIENT_FAILS, auth.PER_CLIENT_WINDOW, auth.GLOBAL_FAILS, auth.GLOBAL_WINDOW, auth.LOCKOUT_SECONDS),
                         (5, 60.0, 20, 600.0, 60.0))

    def test_a_wrong_six_digit_guess_counts_once_and_the_lockout_holds_the_pin(self):
        for _ in range(auth.PER_CLIENT_FAILS):
            with self.assertRaises(AuthError) as cm:
                self.auth.pair(self.wrong6(), "x", "10.0.0.7")
            self.assertEqual(str(cm.exception), "wrong or expired code", "the same words for a code and the PIN")
        with self.assertRaises(AuthError) as cm:
            self.auth.pair(self.pin, "x", "10.0.0.7")
        self.assertIsNotNone(cm.exception.retry_after, "the right PIN is refused while the client is locked out")
        self.clock.t += auth.LOCKOUT_SECONDS + 1
        self.assertEqual(self.auth.pair(self.pin, "x", "10.0.0.7")[1]["role"], "full")

    def test_the_global_lockout_counts_both_lengths(self):
        for i in range(auth.GLOBAL_FAILS):
            with self.assertRaises(AuthError):
                self.auth.pair(self.wrong6() if i % 2 else "0000", "x", "10.0.2.%d" % i)
        with self.assertRaises(AuthError) as cm:
            self.auth.pair(self.pin, "x", "10.9.9.9")
        self.assertIsNotNone(cm.exception.retry_after)

    def test_a_join_code_does_not_buy_more_pin_guesses(self):
        code = self.auth.create_join("view", uses=10)
        for i in range(auth.PER_CLIENT_FAILS - 1):
            with self.assertRaises(AuthError):
                self.auth.pair(self.wrong6(), "x", "10.0.0.8")
        self.auth.pair(code, "guest", "10.0.0.8")
        with self.assertRaises(AuthError):
            self.auth.pair(self.wrong6(), "x", "10.0.0.8")
        with self.assertRaises(AuthError) as cm:
            self.auth.pair(self.pin, "x", "10.0.0.8")
        self.assertIsNotNone(cm.exception.retry_after)

    def test_concurrent_six_digit_guesses_cannot_beat_the_limit(self):
        guesses = []
        real = self.auth._check_pin
        self.auth._check_pin = lambda pin: (guesses.append(pin), real(pin))[1]

        def attempt():
            try:
                self.auth.pair(self.wrong6(), "x", "10.0.0.66")
            except AuthError:
                pass
        threads = [threading.Thread(target=attempt) for _ in range(40)]
        for th in threads:
            th.start()
        for th in threads:
            th.join(30)
        self.assertEqual(len(guesses), auth.PER_CLIENT_FAILS)

    # --- the PIN on a connection that may not take it (plain http, owner access https-only) ----------
    def test_the_right_pin_where_it_may_not_go_is_refused_and_replaced(self):
        before = len(self.settings.data["devices"])
        with self.assertRaises(auth.PinNotHere):
            self.auth.pair(self.pin, "over http", "10.0.0.9", pin_here=False)
        self.assertEqual(len(self.settings.data["devices"]), before)
        self.assertNotEqual(self.auth.current_pin, self.pin)
        with self.assertRaises(AuthError):
            self.auth.pair(self.pin, "listener", "10.0.0.10")
        self.assertEqual(self.auth.pair(self.auth.current_pin, "over tls", "10.0.0.9")[1]["role"], "full")
        code = self.auth.create_join("view")
        self.assertEqual(self.auth.pair(code, "guest over http", "10.0.0.11", pin_here=False)[1]["role"], "view")
        with self.assertRaises(AuthError) as cm:
            self.auth.pair(self.wrong6(), "x", "10.0.0.12", pin_here=False)
        self.assertNotIsInstance(cm.exception, auth.PinNotHere, "a wrong guess replaces nothing")


if __name__ == "__main__":
    unittest.main()
