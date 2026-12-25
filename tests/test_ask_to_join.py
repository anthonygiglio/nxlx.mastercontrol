# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Ask to join (D176, mctl/asktojoin.py): a device with no code asks, an Owner lets it in.

Each security rule has its test here: a request alone grants nothing; only an Owner answers (an Operator, a Guest, a
device that is not signed in and a support session are refused); the request secret, never the two digit number, is
what the asker waits with; the token is handed over once, on the kind of connection the request was made on; a request
runs out; the limits and the throttles (counted apart from the PIN's guesses); the https-only rules of D79; the
Owner's switch, off by default; an Owner's "15 min"; the pause after requests in a row that were not let in; no two
waiting requests share a number; a refused address waits before it asks again; two Owners answering at once make one
device; an Owner removed while answering makes none; a device removed before it collects its token is not handed one;
and each request and its outcome is in the journal."""
import json
import os
import shutil
import tempfile
import threading
import unittest
from unittest import mock

from mctl import asktojoin as A, auth as auth_mod
from mctl.auth import Auth, AuthError
from mctl.settings import Settings
import tests  # noqa: F401  (the run's own temp folder and ranked locks)
from tests.test_auth import Clock
from tests.test_https import HttpsBase
from tests.test_server import ServerBase

SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
OWNER = {"id": "aaaaaaaa", "name": "Owner iPad", "role": "full"}


class Core(unittest.TestCase):
    """The requests themselves, with a clock of the test's own."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.settings = Settings(os.path.join(self.dir, "s.json"))
        self.settings.load()
        self.clock = Clock()
        self.auth = Auth(self.settings, clock=self.clock, now=self.clock)
        self.lines = []
        self.owner_ok = True
        self.asks = A.AskToJoin(self.auth, self.settings, owner_ok=lambda secure: self.owner_ok or secure,
                                clock=self.clock, log=self.lines.append)
        self.asks.set_enabled(True)

    def ask(self, client="192.168.1.30", name="iPhone", secure=False):
        return self.asks.ask(name, SAFARI, client, secure)

    def only(self):
        out = self.asks.for_owners()["open"]
        self.assertEqual(len(out), 1, out)
        return out[0]

    # --- a request grants nothing by itself ------------------------------------------------------
    def test_a_request_alone_grants_nothing(self):
        secret, view = self.ask()
        self.assertEqual(view["state"], "waiting")
        self.assertEqual(view["seconds_left"], A.ASK_SECONDS)
        self.assertEqual(self.settings.data["devices"], [], "no device until an Owner answers")
        out = self.asks.wait(secret, False)
        self.assertEqual(out["state"], "waiting")
        self.assertNotIn("token", out)
        self.assertGreaterEqual(len(secret), 40, "a long secret")
        for _ in range(20):
            self.clock.t += 5
            self.assertNotIn("token", self.asks.wait(secret, False))
        self.assertEqual(self.settings.data["devices"], [])
        # the number is for the humans: it pairs nothing and holds nothing
        number = "%02d" % view["number"]
        with self.assertRaises(AuthError):
            self.auth.pair(number, "x", "192.168.1.31")
        with self.assertRaises(A.AskGone):
            self.asks.wait(number, False)
        with self.assertRaises(A.AskGone):
            self.asks.wait(str(view["number"]), False)
        with self.assertRaises(A.AskGone):
            self.asks.wait(self.only()["id"], False)            # nor the id the Owners see

    def test_each_role_is_let_in_with_the_record_of_a_pairing_by_code_and_the_token_is_handed_over_once(self):
        for i, role in enumerate(("view", "live", "full")):
            secret, view = self.ask(client="192.168.1.%d" % (40 + i), name="phone %d" % i)
            done = self.asks.answer(self.only()["id"], role, OWNER)
            self.assertEqual((done["how"], done["role"], done["by"]), ("let in", role, "Owner iPad"))
            rec = [d for d in self.settings.data["devices"] if d["name"] == "phone %d" % i][0]
            self.assertEqual((rec["role"], rec["via"], rec["by"]), (role, "ask", "Owner iPad"))
            self.assertNotIn("secure", rec, "asked over plain http")
            out = self.asks.wait(secret, False)
            self.assertEqual(out["state"], "let in")
            self.assertEqual(out["device"]["role"], role)
            self.assertEqual(out["device"]["by"], "Owner iPad")
            self.assertEqual(self.auth.authenticate(out["token"])["id"], rec["id"])
            with self.assertRaises(A.AskGone, msg="collected once"):
                self.asks.wait(secret, False)
            self.assertEqual(self.asks.for_owners()["open"], [])
        self.assertEqual(len(self.settings.data["devices"]), 3)

    def test_the_secret_is_needed_and_a_wrong_one_finds_nothing(self):
        secret, _ = self.ask()
        self.asks.answer(self.only()["id"], "view", OWNER)
        for wrong in ("", None, 42, secret[:-1], secret + "x", "x" * 300, secret.upper() if secret != secret.upper() else secret.lower()):
            with self.assertRaises(A.AskGone, msg=repr(wrong)):
                self.asks.wait(wrong, False)
            self.assertIsNone(self.asks.cancel(wrong))
        self.assertIn("token", self.asks.wait(secret, False))

    def test_a_token_not_collected_in_time_is_taken_back(self):
        secret, _ = self.ask()
        self.asks.answer(self.only()["id"], "live", OWNER)
        self.assertEqual(len(self.settings.data["devices"]), 1)
        self.clock.t += A.COLLECT_SECONDS + 1
        self.asks.for_owners()
        self.assertEqual(self.settings.data["devices"], [], "the device nobody collected is removed")
        out = self.asks.wait(secret, False)
        self.assertEqual(out["state"], "not collected")
        self.assertNotIn("token", out)
        self.assertTrue(any("did not collect" in l for l in self.lines))

    # --- expiry, refusal, cancel --------------------------------------------------------------------
    def test_a_request_runs_out_after_two_minutes(self):
        secret, _ = self.ask()
        ident = self.only()["id"]
        self.clock.t += A.ASK_SECONDS - 1
        self.assertEqual(self.asks.wait(secret, False)["state"], "waiting")
        self.clock.t += 2
        self.assertEqual(self.asks.wait(secret, False)["state"], "expired")
        self.assertEqual(self.asks.for_owners()["open"], [])
        with self.assertRaises(A.AskAnswered):
            self.asks.answer(ident, "full", OWNER)
        self.assertEqual(self.settings.data["devices"], [])
        self.assertTrue(any("nobody answered" in l for l in self.lines))
        self.clock.t += A.KEEP_SECONDS + 1
        with self.assertRaises(A.AskGone, msg="an ended request is forgotten after a while"):
            self.asks.wait(secret, False)

    def test_refused_says_so_and_that_address_waits_before_asking_again(self):
        secret, _ = self.ask(client="192.168.1.50")
        done = self.asks.answer(self.only()["id"], "refuse", OWNER)
        self.assertEqual(done["how"], "refused")
        self.assertEqual(self.asks.wait(secret, False)["state"], "refused")
        self.assertEqual(self.settings.data["devices"], [])
        with self.assertRaises(A.AskLimit) as e:
            self.ask(client="192.168.1.50")
        self.assertGreater(e.exception.retry_after, 0)
        self.ask(client="192.168.1.51")             # another address is not held
        self.clock.t += A.REFUSED_COOL + 1
        self.ask(client="192.168.1.50")

    def test_cancel_ends_a_waiting_request(self):
        secret, _ = self.ask()
        ident = self.only()["id"]
        self.assertTrue(self.asks.cancel(secret))
        self.assertEqual(self.asks.wait(secret, False)["state"], "cancelled")
        with self.assertRaises(A.AskAnswered):
            self.asks.answer(ident, "view", OWNER)
        self.assertEqual(self.asks.for_owners()["done"][-1]["how"], "cancelled")

    # --- limits and throttles -------------------------------------------------------------------
    def test_at_most_three_open_and_one_per_address(self):
        s1, v1 = self.ask(client="192.168.1.60")
        s1b, _ = self.ask(client="192.168.1.60")          # the same address again: its first request ends
        self.assertEqual(self.asks.wait(s1, False)["state"], "cancelled")
        self.assertEqual(len(self.asks.for_owners()["open"]), 1)
        self.ask(client="192.168.1.61")
        self.ask(client="192.168.1.62")
        self.assertEqual(len(self.asks.for_owners()["open"]), A.MAX_OPEN)
        with self.assertRaises(A.AskLimit) as e:
            self.ask(client="192.168.1.63")
        self.assertLessEqual(e.exception.retry_after, A.ASK_SECONDS + 1)
        self.assertEqual(len(self.asks.for_owners()["open"]), A.MAX_OPEN)

    def test_per_client_and_global_throttles(self):
        for _ in range(A.ASK_PER_CLIENT):
            self.ask(client="192.168.1.70")
        with self.assertRaises(A.AskLimit):
            self.ask(client="192.168.1.70")
        self.clock.t += A.ASK_PER_CLIENT_WINDOW + 1
        self.ask(client="192.168.1.70")
        # all clients together (each request is cancelled at once so the open limit does not bite first)
        self.clock.t += A.ASK_GLOBAL_WINDOW + 1
        for i in range(A.ASK_GLOBAL):
            s, _ = self.ask(client="10.0.0.%d" % i)
            self.asks.cancel(s)
        with self.assertRaises(A.AskLimit) as e:
            self.ask(client="10.0.1.1")
        self.assertGreater(e.exception.retry_after, 0)
        self.clock.t += A.ASK_GLOBAL_WINDOW + 1
        self.ask(client="10.0.1.1")

    def test_asking_and_pin_guesses_are_counted_apart(self):
        # wrong codes until the client and then the whole node is locked out of pairing: asking still works
        for i in range(auth_mod.GLOBAL_FAILS):
            try:
                self.auth.pair("000001" if self.auth.current_pin != "000001" else "000002", "x", "192.168.2.%d" % (i // 4))
            except AuthError:
                pass
        with self.assertRaises(AuthError):
            self.auth.pair(self.auth.current_pin, "x", "192.168.3.1")       # locked for everyone
        self.ask(client="192.168.2.0")
        # and asking as often as allowed costs no PIN guess: the PIN pairs once the lockout is lifted
        self.auth.clear_lockout()
        for i in range(A.ASK_PER_CLIENT):
            self.ask(client="192.168.4.1")
        self.assertEqual(self.auth.pair(self.auth.current_pin, "owner", "192.168.4.1")[1]["role"], "full")

    def test_no_two_waiting_requests_share_a_number(self):
        seen = []
        real = A.secrets.choice

        def choice(seq):
            seen.append(list(seq))
            return real(seq)
        with mock.patch.object(A.secrets, "choice", choice):
            for i in range(A.MAX_OPEN):
                self.ask(client="192.168.5.%d" % i)
        nums = [r["number"] for r in self.asks.for_owners()["open"]]
        self.assertEqual(len(set(nums)), A.MAX_OPEN)
        self.assertTrue(all(10 <= n <= 99 for n in nums), "two digits")
        self.assertEqual(len(seen[0]), 90)
        self.assertEqual(len(seen[2]), 88, "the numbers in use are not drawn")
        for taken in nums[:2]:
            self.assertNotIn(taken, seen[2])
        # a draw that would always give the same number gives the next free one instead, never a taken one
        for i in range(A.MAX_OPEN):
            s, _ = self.ask(client="192.168.5.%d" % i)         # (the same address again: the waiting one ends)
            self.asks.cancel(s)
        with mock.patch.object(A.secrets, "choice", lambda seq: seq[0]):
            a = self.ask(client="192.168.5.10")[1]["number"]
            b = self.ask(client="192.168.5.11")[1]["number"]
        self.assertEqual((a, b), (10, 11))

    def test_names_are_cleaned_and_bounded(self):
        self.ask(name="Pat‮\u0007 phone " + "x" * 80)
        rec = self.only()
        self.assertNotIn("‮", rec["name"])
        self.assertNotIn("\u0007", rec["name"])
        self.assertLessEqual(len(rec["name"]), 40)
        self.asks.answer(rec["id"], "view", OWNER)
        self.assertEqual(self.settings.data["devices"][0]["name"], rec["name"])

    def test_what_the_owner_sees_comes_from_the_node(self):
        self.asks.ask("Pat's phone", SAFARI, "192.168.1.80", False)
        rec = self.only()
        self.assertEqual(set(rec), {"id", "name", "browser", "where", "number", "seconds_left", "owner"})
        self.assertEqual((rec["browser"], rec["where"]), ("Safari", "on this network"))
        self.assertEqual(A.browser_of(CHROME), "Chrome")
        self.assertEqual(A.browser_of("<script>"), "A browser")
        self.assertEqual(A.browser_of(None), "A browser")
        self.assertEqual(A.where_of("8.8.8.8"), "from another network")
        self.assertEqual(A.where_of("fe80::1"), "on this network")
        self.assertEqual(A.where_of("::ffff:10.1.2.3"), "on this network")
        self.assertEqual(A.where_of("nonsense"), "from another network")

    # --- the https-only rules (D79) -------------------------------------------------------------------
    def test_an_owner_is_never_let_in_where_the_pin_would_not_be_taken(self):
        self.owner_ok = False                    # owner access https-only, the request over plain http
        secret, _ = self.ask(secure=False)
        rec = self.only()
        self.assertFalse(rec["owner"])
        with self.assertRaises(AuthError) as e:
            self.asks.answer(rec["id"], "full", OWNER)
        self.assertNotIsInstance(e.exception, A.AskAnswered)
        self.assertEqual(self.settings.data["devices"], [])
        self.asks.answer(rec["id"], "live", OWNER)          # an Operator still may be
        self.assertEqual(self.asks.wait(secret, False)["device"]["role"], "live")
        # over the secure connection the Owner is offered, and the record says its token was made there
        s2, _ = self.ask(client="192.168.1.91", secure=True)
        rec = self.only()
        self.assertTrue(rec["owner"])
        self.asks.answer(rec["id"], "full", OWNER)
        with self.assertRaises(AuthError, msg="not on a plain connection"):
            self.asks.wait(s2, False)
        out = self.asks.wait(s2, True)
        self.assertEqual(out["device"]["role"], "full")
        self.assertTrue([d for d in self.settings.data["devices"] if d["role"] == "full"][0]["secure"])

    # --- the switch -----------------------------------------------------------------------------
    def test_off_by_default(self):
        fresh = Settings(os.path.join(self.dir, "fresh.json"))
        fresh.load()
        asks = A.AskToJoin(self.auth, fresh, clock=self.clock)
        self.assertFalse(asks.enabled(), "off on a new node")
        self.assertFalse(asks.offered())
        with self.assertRaises(A.AskOff):
            asks.ask("x", SAFARI, "192.168.1.2", False)

    def test_switched_off_nobody_asks_and_waiting_requests_end(self):
        self.assertTrue(self.asks.enabled(), "switched on in setUp")
        secret, _ = self.ask()
        self.asks.set_enabled(False)
        self.assertEqual(self.settings.data["ask_to_join"], {"enabled": False})
        self.assertEqual(self.asks.wait(secret, False)["state"], "switched off")
        with self.assertRaises(A.AskOff):
            self.ask(client="192.168.1.99")
        s2 = Settings(self.settings.path)
        s2.load()
        self.assertFalse(A.AskToJoin(self.auth, s2).enabled(), "kept")
        self.asks.set_enabled(True)
        self.ask(client="192.168.1.99")
        for junk in ({"enabled": "true"}, {"enabled": 1}, {}, [], "on", None, {"enabled": False}):
            self.assertFalse(A.stored_on(junk), "only exactly true is on: %r" % (junk,))
        self.assertTrue(A.stored_on({"enabled": True}))
        with self.assertRaises(AuthError):
            self.asks.set_enabled("off")

    # --- an Owner's stop, and the node's own pause --------------------------------------------------
    def test_an_owner_stops_requests_for_15_minutes(self):
        secret, _ = self.ask()
        left = self.asks.pause(by="Owner iPad")
        self.assertEqual(left, int(A.PAUSE_SECONDS))
        self.assertEqual(self.asks.wait(secret, False)["state"], "stopped", "the waiting ones end")
        self.assertFalse(self.asks.offered(), "the Connect screen does not offer it")
        self.assertTrue(self.asks.enabled(), "the switch stays as it was")
        self.assertEqual(self.asks.for_owners()["paused"], int(A.PAUSE_SECONDS))
        with self.assertRaises(A.AskOff) as e:
            self.ask(client="192.168.1.31")
        self.assertGreater(e.exception.retry_after, A.PAUSE_SECONDS - 5)
        self.clock.t += A.PAUSE_SECONDS + 1
        self.assertTrue(self.asks.offered(), "then it takes them again by itself")
        self.ask(client="192.168.1.31")

    def test_three_in_a_row_not_let_in_hold_new_requests_off_for_ten_minutes(self):
        # refused, unanswered, refused: three in a row from three addresses
        self.ask(client="192.168.7.1")
        self.asks.answer(self.only()["id"], "refuse", OWNER)
        self.ask(client="192.168.7.2")
        self.clock.t += A.ASK_SECONDS + 1
        self.asks.for_owners()                                    # (it runs out)
        self.ask(client="192.168.7.3")
        self.asks.answer(self.only()["id"], "refuse", OWNER)
        with self.assertRaises(A.AskLimit) as e:
            self.ask(client="192.168.7.4")
        self.assertGreater(e.exception.retry_after, A.STREAK_PAUSE - 5)
        self.assertIn("for a while", str(e.exception))
        self.assertTrue(any("in a row" in l for l in self.lines))
        self.clock.t += A.STREAK_PAUSE + 1
        s, _ = self.ask(client="192.168.7.4")
        self.asks.cancel(s)                                    # (a cancelled request does not count)
        # a let-in starts the count again: refused, refused, let in, refused, refused: never held
        for i, answer in enumerate(("refuse", "refuse", "view", "refuse", "refuse")):
            self.ask(client="192.168.8.%d" % i)
            self.asks.answer(self.only()["id"], answer, OWNER)
        self.ask(client="192.168.8.9")                         # not held
        self.assertEqual(self.asks._streak, 2)

    def test_an_owner_sees_the_hold_and_switching_on_ends_it(self):
        for i in range(A.STREAK):
            self.ask(client="192.168.9.%d" % i)
            self.asks.answer(self.only()["id"], "refuse", OWNER)
        held = self.asks.for_owners()["held"]
        self.assertGreater(held, A.STREAK_PAUSE - 5)
        self.assertEqual(self.asks.held_for(), held)
        with self.assertRaises(A.AskLimit):
            self.ask(client="192.168.9.20")
        self.asks.set_enabled(True)                            # (on while on: the Setup switch pressed again)
        self.assertEqual((self.asks.held_for(), self.asks.for_owners()["held"], self.asks._streak), (0, 0, 0))
        s, _ = self.ask(client="192.168.9.20")                 # taken again
        self.asks.cancel(s)

    def test_on_while_on_ends_a_15_minute_stop(self):
        self.asks.pause("Owner phone")
        self.assertGreater(self.asks.paused_for(), 0)
        self.asks.set_enabled(True)
        self.assertEqual(self.asks.paused_for(), 0)
        self.assertTrue(self.asks.offered())

    def test_while_off_there_is_nothing_to_see_or_answer(self):
        self.ask()
        ident = self.only()["id"]
        self.asks.set_enabled(False)
        self.assertEqual(self.asks.for_owners(), {"open": [], "done": [], "paused": 0, "held": 0})
        with self.assertRaises(A.AskOff):
            self.asks.answer(ident, "view", OWNER)
        self.assertEqual(self.asks.for_owners()["open"], [])

    # --- removed before the token is collected, reset, an Owner removed while answering -------------
    def test_a_device_removed_before_it_collects_its_token_is_not_handed_one(self):
        secret, _ = self.ask()
        done = self.asks.answer(self.only()["id"], "live", OWNER)
        self.auth.revoke(done["device"]["id"])
        out = self.asks.wait(secret, False)
        self.assertEqual(out["state"], "removed")
        self.assertNotIn("token", out)
        self.assertEqual(self.asks.for_owners()["done"][-1]["how"], "removed")

    def test_not_collected_is_what_the_owners_see_last(self):
        self.ask()
        ident = self.only()["id"]
        self.asks.answer(ident, "live", OWNER)
        self.clock.t += A.COLLECT_SECONDS + 1
        done = [d for d in self.asks.for_owners()["done"] if d["id"] == ident]
        self.assertEqual(done[-1]["how"], "not collected")

    def test_clear_ends_every_request_and_takes_back_an_uncollected_device(self):
        s1, _ = self.ask(client="192.168.9.1")
        s2, _ = self.ask(client="192.168.9.2")
        first = self.asks.for_owners()["open"][0]["id"]
        self.asks.answer(first, "view", OWNER)
        self.asks.pause()
        self.asks.clear("reset")
        self.assertEqual(self.settings.data["devices"], [], "the device let in and not collected is removed")
        self.assertEqual(self.asks.wait(s1, False)["state"], "reset")
        self.assertEqual(self.asks.for_owners()["open"], [])
        self.assertTrue(self.asks.offered(), "and no pause is left")

    def test_an_owner_removed_while_answering_makes_no_device(self):
        self.ask()
        ident = self.only()["id"]
        calls = []

        def check():                       # still paired before the device is made, gone after
            calls.append(1)
            return len(calls) == 1
        with self.assertRaises(auth_mod.NotPaired):
            self.asks.answer(ident, "full", OWNER, check=check)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.settings.data["devices"], [], "what was made is taken back")

    def test_its_lock_has_a_place_in_the_order(self):
        self.assertEqual(getattr(self.asks._lock, "name", None), "asks")
        self.ask()
        self.asks.answer(self.only()["id"], "view", OWNER)       # takes auth's and the settings' locks under it

    # --- two Owners at once -------------------------------------------------------------------------
    def test_two_owners_answering_at_once_make_one_device(self):
        for trial in range(10):
            self.ask(client="192.168.6.%d" % trial, name="phone %d" % trial)
            ident = self.only()["id"]
            go, results = threading.Barrier(2), []

            def answer(choice, who):
                go.wait()
                try:
                    results.append(self.asks.answer(ident, choice, dict(OWNER, name=who))["how"])
                except A.AskAnswered as e:
                    results.append("answered: %s" % e.how["how"])
            ts = [threading.Thread(target=answer, args=(c, w)) for c, w in (("full", "Owner A"), ("view" if trial % 2 else "refuse", "Owner B"))]
            for t in ts:
                t.start()
            for t in ts:
                t.join(10)
            self.assertEqual(len(results), 2)
            self.assertEqual(sum(1 for r in results if not r.startswith("answered")), 1, results)
            self.clock.t += A.REFUSED_COOL + 1
        made = [d for d in self.settings.data["devices"] if d.get("via") == "ask"]
        self.assertLessEqual(len(made), 10)
        self.assertEqual(len({d["name"] for d in made}), len(made), "never two devices for one request")


class OverHttp(ServerBase):
    """The routes, the gate and the cookie, over the real server."""

    def setUp(self):
        super().setUp()
        self.lines = []
        self.api.log = self.lines.append
        self.api.asks.set_enabled(True)
        self.owner, _ = self.pair("owner laptop")
        code = self.auth.create_join("live")
        st, body, _ = self.call("POST", "/api/pair", {"pin": code, "name": "operator"})
        self.operator = body["token"]
        code = self.auth.create_join("view")
        self.guest = self.call("POST", "/api/pair", {"pin": code, "name": "guest"})[1]["token"]

    def ask(self, name="iPhone"):
        st, body, _ = self.call("POST", "/api/access/ask", {"name": name, "tz": "America/Regina"}, headers={"User-Agent": SAFARI})
        self.assertEqual(st, 200, body)
        return body

    def open_ids(self, token=None):
        st, body, _ = self.call("GET", "/api/status", token=token or self.owner)
        self.assertEqual(st, 200, body)
        return [r["id"] for r in body["asks"]["open"]], body

    def test_the_whole_way_with_the_cookie(self):
        st, hello, _ = self.call("GET", "/api/hello")
        self.assertIs(hello["ask"], True)
        asked = self.ask()
        self.assertEqual(set(asked), {"state", "number", "name", "seconds_left", "secret"})
        before = len(self.settings.data["devices"])
        ids, status = self.open_ids()
        shown = status["asks"]["open"][0]
        self.assertEqual((shown["name"], shown["browser"], shown["number"]), ("iPhone", "Safari", asked["number"]))
        self.assertNotIn("secret", json.dumps(status), "the Owners never see the secret")
        self.assertNotIn(asked["secret"], json.dumps(status))
        st, body, _ = self.call("POST", "/api/access/ask/wait", {"secret": asked["secret"]})
        self.assertEqual((st, body["state"]), (200, "waiting"))
        self.assertEqual(len(self.settings.data["devices"]), before)
        st, body, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "live"}, token=self.owner)
        self.assertEqual((st, body["done"]["how"], body["done"]["role"], body["done"]["by"]), (200, "let in", "live", "owner laptop"), body)
        st, body, r = self.call("POST", "/api/access/ask/wait", {"secret": asked["secret"]})
        self.assertEqual((st, body["state"], body["device"]["role"]), (200, "let in", "live"), body)
        cookie = r.getheader("Set-Cookie")
        self.assertIn("mctl_token=" + body["token"], cookie)
        self.assertIn("HttpOnly", cookie)
        st, me, _ = self.call("GET", "/api/status", headers={"Cookie": "mctl_token=" + body["token"]})
        self.assertEqual((st, me["device"]["role"]), (200, "live"))
        self.assertNotIn("asks", me, "an Operator never sees the requests")
        self.assertEqual(self.call("POST", "/api/access/ask/wait", {"secret": asked["secret"]})[0], 404, "once")
        # the journal: the request and its outcome
        self.assertTrue(any("ask to join" in l and "asked from" in l for l in self.lines), self.lines)
        self.assertTrue(any("let in as live" in l for l in self.lines), self.lines)
        self.assertTrue(any("collected its token" in l for l in self.lines), self.lines)
        self.assertFalse(any(asked["secret"] in l or body["token"] in l for l in self.lines), "no secret in the journal")

    def test_only_an_owner_answers_or_switches(self):
        self.ask()
        ids, _ = self.open_ids()
        for who, token, status in (("operator", self.operator, 403), ("guest", self.guest, 403), ("nobody", None, 401)):
            for path, body in (("/api/access/asks/answer", {"id": ids[0], "answer": "full"}), ("/api/access/asks/switch", {"on": False}),
                               ("/api/access/asks/pause", {})):
                st, out, _ = self.call("POST", path, body, token=token)
                self.assertEqual(st, status, (who, path, out))
            if token:
                st, out, _ = self.call("GET", "/api/status", token=token)
                self.assertNotIn("asks", out, who)
        self.assertEqual(len(self.settings.data["devices"]), 3, "nobody was let in")
        self.assertTrue(self.api.asks.enabled())
        # nothing the asker sends decides the role: extra keys are refused at the answer, and the ask takes none
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "full", "role": "view"}, token=self.owner)
        self.assertEqual(st, 400)
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "admin"}, token=self.owner)
        self.assertEqual(st, 400)

    def test_a_support_session_neither_asks_nor_answers(self):
        tunnel = "10.77.0.9"
        self.ask()
        ids, _ = self.open_ids()
        self.api.support.is_remote = lambda client: client == tunnel
        support = {"id": "support-1", "name": "support", "role": "full", "remote": True}
        for method, path, body, dev in (("POST", "/api/access/ask", {"name": "x"}, None),
                                        ("POST", "/api/access/ask/wait", {"secret": "x"}, None),
                                        ("POST", "/api/access/ask/cancel", {"secret": "x"}, None),
                                        ("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "full"}, support),
                                        ("POST", "/api/access/asks/switch", {"on": False}, support),
                                        ("POST", "/api/access/asks/pause", {}, support)):
            st, out = self.api.handle(method, path, body, dev, tunnel)
            self.assertEqual(st, 403, (path, out))
        st, out = self.api.handle("GET", "/api/status", {}, support, tunnel)
        self.assertEqual(st, 200)
        self.assertNotIn("asks", out, "a support session does not see the requests")
        self.assertFalse(self.api.handle("GET", "/api/hello", {}, None, tunnel)[1]["ask"])
        self.assertEqual(len(self.api.asks.for_owners()["open"]), 1)

    def test_a_paired_device_does_not_ask(self):
        st, out, _ = self.call("POST", "/api/access/ask", {"name": "x"}, token=self.guest)
        self.assertEqual(st, 409, out)

    def test_switched_off_the_route_refuses_and_hello_says_so(self):
        st, out, _ = self.call("POST", "/api/access/asks/switch", {"on": False}, token=self.owner)
        self.assertEqual((st, out["ask"]), (200, {"enabled": False, "paused": 0, "held": 0}), out)
        self.assertIs(self.call("GET", "/api/hello")[1]["ask"], False)
        st, out, _ = self.call("POST", "/api/access/ask", {"name": "x"})
        self.assertEqual(st, 403, out)
        self.assertTrue(any("switched off" in l for l in self.lines))
        st, out, _ = self.call("GET", "/api/access", token=self.owner)
        self.assertEqual(out["ask"], {"enabled": False, "paused": 0, "held": 0})
        st, out, _ = self.call("POST", "/api/access/asks/switch", {"on": "yes"}, token=self.owner)
        self.assertEqual(st, 400)

    def test_limits_answer_429_with_retry_after(self):
        for _ in range(auth_mod_limit()):
            self.ask()
        st, out, r = self.call("POST", "/api/access/ask", {"name": "x"})
        self.assertEqual(st, 429, out)
        self.assertTrue(r.getheader("Retry-After"))
        st, out, _ = self.call("POST", "/api/access/ask", {"name": "y" * 201})
        self.assertIn(st, (400, 429))

    def test_stop_requests_for_15_minutes_hides_it_on_the_connect_screen(self):
        asked = self.ask()
        st, out, _ = self.call("POST", "/api/access/asks/pause", {}, token=self.owner)
        self.assertEqual((st, out["paused"]), (200, int(A.PAUSE_SECONDS)), out)
        self.assertIs(self.call("GET", "/api/hello")[1]["ask"], False)
        self.assertEqual(self.call("POST", "/api/access/ask/wait", {"secret": asked["secret"]})[1]["state"], "stopped")
        st, out, r = self.call("POST", "/api/access/ask", {"name": "x"})
        self.assertEqual(st, 403, out)
        self.assertTrue(r.getheader("Retry-After"))
        self.assertEqual(self.call("POST", "/api/access/asks/pause", {"minutes": 99}, token=self.owner)[0], 400, "nothing to choose")
        st, out, _ = self.call("GET", "/api/access", token=self.owner)
        self.assertGreater(out["ask"]["paused"], 0)

    def test_a_let_in_owner_is_taken_back_when_owner_access_turns_https_only_before_it_collects(self):
        asked = self.ask()
        ids, _ = self.open_ids()
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "full"}, token=self.owner)
        self.assertEqual(st, 200, out)
        made = out["done"]
        class Box:              # owner access switched to https-only after the answer (the request was made over http)
            def effective(self):
                return True

            def pin_allowed(self, secure):
                return secure

            def owner_gate(self, device, secure, path):
                return None             # (the asker is not signed in: the gate has nothing to say)

            def https_address(self):
                return "https://node.local/"

            def mark_secure(self, ident):
                pass
        box = Box()
        with mock.patch.object(self.api, "https", box, create=True):
            st, body, r = self.call("POST", "/api/access/ask/wait", {"secret": asked["secret"]})
        self.assertEqual(st, 403, body)
        self.assertNotIn("token", body)
        self.assertIsNone(r.getheader("Set-Cookie"))
        self.assertNotIn(made["name"], [d["name"] for d in self.settings.data["devices"] if d.get("via") == "ask"], "the device is taken back")

    def test_another_owner_answering_first_gets_409_with_how_it_ended(self):
        second, _ = self.pair("owner phone")
        self.ask()
        ids, _ = self.open_ids()
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "refuse"}, token=self.owner)
        self.assertEqual(st, 200, out)
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": ids[0], "answer": "full"}, token=second)
        self.assertEqual(st, 409, out)
        self.assertEqual((out["done"]["how"], out["done"]["by"]), ("refused", "owner laptop"))
        st, status, _ = self.call("GET", "/api/status", token=second)
        self.assertEqual(status["asks"]["done"][-1]["how"], "refused", "the other panel learns how it ended")


def auth_mod_limit():
    return A.ASK_PER_CLIENT


class HttpsOnly(HttpsBase):
    """Owner access https-only (D79): no Owner for a request made over plain http; an Owner answers only from a session
    that may act as an Owner; the token goes over the kind of connection the request was made on."""

    def setUp(self):
        super().setUp()
        self.api.asks.set_enabled(True)
        self.full, _ = self.pair("owner laptop")
        self.assertEqual(self.install(self.request_and_sign())[0], 200)
        self.secure = self.scall("POST", "/api/pair", {"pin": self.pin, "name": "owner phone, tls"})[1]["token"]
        st, body, _ = self.scall("POST", "/api/https/owner-only", {"on": True}, token=self.secure)
        self.assertEqual(st, 200, body)

    def test_over_http_no_owner_and_over_https_one_with_the_token_over_https(self):
        st, plain, _ = self.call("POST", "/api/access/ask", {"name": "plain phone"})
        self.assertEqual(st, 200, plain)
        # an Owner over plain http cannot even read or answer (the gate)
        self.assertEqual(self.call("GET", "/api/status", token=self.full)[0], 403)
        st, status, _ = self.scall("GET", "/api/status", token=self.secure)
        rec = status["asks"]["open"][0]
        self.assertIs(rec["owner"], False, "no Owner for a request made over plain http")
        st, out, _ = self.call("POST", "/api/access/asks/answer", {"id": rec["id"], "answer": "view"}, token=self.secure)
        self.assertEqual(st, 403, "an Owner answers over the secure connection only")
        st, out, _ = self.scall("POST", "/api/access/asks/answer", {"id": rec["id"], "answer": "view"}, token=self.full)
        self.assertEqual(st, 403, "nor with a token made over plain http")
        st, out, _ = self.scall("POST", "/api/access/asks/answer", {"id": rec["id"], "answer": "full"}, token=self.secure)
        self.assertEqual(st, 403, out)
        self.assertNotIn("plain phone", [d["name"] for d in self.settings.data["devices"]])
        st, out, _ = self.scall("POST", "/api/access/asks/answer", {"id": rec["id"], "answer": "view"}, token=self.secure)
        self.assertEqual(st, 200, out)
        st, out, _ = self.call("POST", "/api/access/ask/wait", {"secret": plain["secret"]})
        self.assertEqual((st, out["device"]["role"]), (200, "view"))
        # over https: an Owner, and the token only over https
        st, tls, _ = self.scall("POST", "/api/access/ask", {"name": "tls phone"})
        self.assertEqual(st, 200, tls)
        rec = self.scall("GET", "/api/status", token=self.secure)[1]["asks"]["open"][0]
        self.assertIs(rec["owner"], True)
        st, out, _ = self.scall("POST", "/api/access/asks/answer", {"id": rec["id"], "answer": "full"}, token=self.secure)
        self.assertEqual(st, 200, out)
        st, out, _ = self.call("POST", "/api/access/ask/wait", {"secret": tls["secret"]})
        self.assertEqual(st, 403, "not handed over on plain http")
        self.assertNotIn("token", out)
        st, out, r = self.scall("POST", "/api/access/ask/wait", {"secret": tls["secret"]})
        self.assertEqual((st, out["device"]["role"]), (200, "full"), out)
        self.assertIn("__Host-mctl_token=", r.getheader("Set-Cookie"))
        # the new Owner is one D79 lets act: its token was made over the secure connection
        self.assertEqual(self.scall("GET", "/api/https", token=out["token"])[0], 200)


if __name__ == "__main__":
    unittest.main()
