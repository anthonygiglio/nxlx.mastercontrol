# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The new panel beside the classic one (D155): its three files as shipped, and how the node serves its page.

The page (mctl/web/next.html) is held to what the classic page is held to (tests/test_page_files.py): load.js first,
every other script named with what it leaves, nothing written into the page that its policy would refuse. The script
never writes markup and asks the node only for routes the node has; the style sheet takes every colour from the
theme. The node serves the page to anybody, as it serves the classic one, with the look in use and the same policy,
and the classic page stays what the node's address answers with. The switch between the two is held in a browser
by tests/ui/next-frame.js."""
import os
import re
import unittest

from mctl import server, themes
from tests import test_page_files as pages
from tests.test_webapp import Head, RealPanel

WEB = server.WEB_DIR


def read(name):
    with open(os.path.join(WEB, name), encoding="utf-8") as f:
        return f.read()


def code(text):
    """A script or a style sheet without its comments (the comments may name what the code must not hold)."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


class NextFilesTest(unittest.TestCase):
    def test_the_page_is_wholly_under_load_js(self):
        text = read("next.html")
        found = pages.problems(text, lambda url: url in pages.MADE_BY_THE_SERVER or os.path.isfile(os.path.join(WEB, url.lstrip("/"))),
                               lambda url: read(url.lstrip("/")))
        self.assertEqual(found, [])
        got = [(kind, url, attrs.get("data-gives")) for kind, url, attrs, _ in pages.files_of(text)]
        self.assertEqual(got, [("script", "/load.js", None), ("sheet", "/theme.css", None), ("sheet", "/next.css", None), ("script", "/next.js", "mctlNext")])

    def test_the_page_holds_nothing_its_policy_refuses(self):
        text = read("next.html")
        self.assertNotRegex(text, r"\sstyle\s*=")                 # no style attribute
        self.assertNotRegex(text, r"<style\b")
        self.assertNotRegex(text, r"\son[a-z]+\s*=")              # no handler attribute
        self.assertNotRegex(text, r"(?:src|href)\s*=\s*[\"']?(?:https?:)?//")      # nothing from another address
        self.assertIn(server.HTML_TAG.decode("ascii"), text)      # where the node writes the look in use

    def test_the_frame_is_in_the_page_four_tabs_in_order_and_the_strip(self):
        text = read("next.html")
        self.assertEqual(re.findall(r'role="tab" id="nxtab-(\w+)" data-tab="(\w+)"[^>]*>([^<]+)<', text),
                         [("play", "play", "Play"), ("library", "library", "Library"), ("control", "control", "Control"), ("setup", "setup", "Setup")])
        self.assertEqual(re.findall(r'aria-selected="true"', text), ['aria-selected="true"'])       # one tab is open, the first
        self.assertEqual(re.findall(r'<button type="button" class="nx-hold[^"]*" id="(\w+)"', text), ["nxstop", "nxpause", "nxfade", "nxblack"])
        # every screen has the way back, as a link that needs no script: the classic panel forgets the choice at #classic
        self.assertEqual(len(re.findall(r'href="/#classic" data-classic', text)), 4)
        self.assertIn("location.hash === '#classic'", read("app.js"))

    def test_the_script_never_writes_markup_and_says_it_started_last(self):
        text = code(read("next.js"))
        for word in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"):
            self.assertNotIn(word, text)
        self.assertEqual(re.findall(r"^( *)window\.mctlNext\s*=[^=]", read("next.js"), re.M), ["  "])
        statements = [line.strip() for line in text.rstrip().split("\n") if line.strip()]
        self.assertEqual(statements[-2:], ["window.mctlNext = true;", "})();"])

    def test_the_script_asks_only_for_routes_the_node_has(self):
        from mctl import api as api_mod
        with open(api_mod.__file__, encoding="utf-8") as f:
            routes = set(re.findall(r'\("(GET|POST)", "(/api/[a-z/]+)"\)', f.read()))
        asked = set(re.findall(r"api\('(GET|POST)', '(/api/[a-z/]+)'", read("next.js")))
        asked |= {("POST", path) for path in re.findall(r"act\('(/api/[a-z/]+)'", read("next.js"))}
        self.assertEqual(asked, {("GET", "/api/status"), ("GET", "/api/health"), ("GET", "/api/nodes"), ("POST", "/api/handover/ticket"),
                                 ("POST", "/api/control"), ("POST", "/api/fade"), ("POST", "/api/blackout")})
        self.assertEqual(asked - routes, set())

    def test_the_style_sheet_takes_every_colour_from_the_theme(self):
        css = code(read("next.css"))
        self.assertEqual(re.findall(r"#[0-9a-fA-F]{3,8}\b", css), [])
        self.assertEqual(re.findall(r"\b(?:rgba?|hsla?)\(", css), [])
        named = set(re.findall(r"var\(--(?!nx-)([a-z0-9-]+)", css))
        tokens = set(themes.TOKENS) | {"ar-%s%s" % (a, s) for a in themes.AREAS for s in ("", "-on", "-ink")}
        tokens |= {"st-%s%s" % (s, e) for s in themes.STATES for e in ("", "-on")} | {"tk-f-text", "tk-f-number"}
        self.assertEqual(named - tokens, set())
        # the four areas each have a theme colour of their own where the look has one per area
        for area in ("clips", "mix", "room", "system"):
            self.assertIn("var(--ar-%s, var(--ac))" % area, css)
        # the fonts are the two the node serves, under the names the classic sheet uses
        self.assertEqual(sorted(re.findall(r"url\((/fonts/[^)]+)\)", css)), sorted(re.findall(r"url\((/fonts/[^)]+)\)", read("app.css"))))
        self.assertNotRegex(css, r"url\((?!/fonts/)")
        self.assertNotIn("position: fixed", css)          # the panel is a size container: see the top of the sheet

    def test_the_style_sheet_closes_every_block_it_opens(self):
        depth = 0
        for char in code(read("next.css")):
            depth += (char == "{") - (char == "}")
            self.assertGreaterEqual(depth, 0)
        self.assertEqual(depth, 0)


class NextServedTest(RealPanel):
    def test_the_node_serves_the_new_page_with_the_look_in_use_and_the_policy(self):
        for name in ("dark-stage", "signal", "signal-light"):
            self.look(name)
            r, body = self.fetch("/next.html")
            self.assertEqual(r.status, 200, name)
            self.assertEqual(r.getheader("Content-Type"), "text/html; charset=utf-8")
            self.assertEqual(r.getheader("Cache-Control"), "no-store")
            self.assertEqual(r.getheader("Content-Security-Policy"), server.CSP)
            classic, classic_body = self.fetch("/")
            # the same root tag (the style of the look) and the same bar colours as the classic page
            tag = re.compile(rb"<html lang=\"en\"[^>]*>")
            self.assertEqual(tag.search(body).group(0), tag.search(classic_body).group(0), name)
            mine, theirs = Head(body.decode("utf-8")), Head(classic_body.decode("utf-8"))
            self.assertEqual(mine.meta["theme-color"], theirs.meta["theme-color"], name)
            self.assertEqual(mine.meta["apple-mobile-web-app-status-bar-style"], theirs.meta["apple-mobile-web-app-status-bar-style"], name)

    def test_the_classic_page_is_still_what_the_address_answers_with(self):
        r, body = self.fetch("/")
        self.assertEqual(r.status, 200)
        self.assertIn(b'<script src="/app.js" data-gives="mctlApp"></script>', body)
        self.assertNotIn(b"next.js", body)
        self.assertEqual(server.PAGES, ("index.html", "next.html"))

    def test_the_new_files_are_served_and_nothing_under_a_folder_of_theirs(self):
        for path, kind in (("/next.js", "text/javascript; charset=utf-8"), ("/next.css", "text/css; charset=utf-8")):
            r, _ = self.fetch(path)
            self.assertEqual((r.status, r.getheader("Content-Type"), r.getheader("Cache-Control")), (200, kind, "no-store"), path)
        for path in ("/next", "/next/", "/next/index.html"):
            r, _ = self.fetch(path)
            self.assertEqual(r.status, 404, path)


if __name__ == "__main__":
    unittest.main()
