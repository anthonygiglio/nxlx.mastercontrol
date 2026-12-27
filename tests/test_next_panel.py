# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The new panel beside the classic one (D155): its three files as shipped, and how the node serves its page.

The page (mctl/web/next.html) is held to what the classic page is held to (tests/test_page_files.py): load.js first,
every other script named with what it leaves, nothing written into the page that its policy would refuse. The script
never writes markup and asks the node only for routes the node has; the style sheet takes every colour from the
theme. The node serves the page to anybody, as it serves the classic one, with the look in use and the same policy,
and the classic page stays what the node's address answers with: its script goes on to the new page by default (D178),
before it draws anything. The switch between the two is held in a browser by tests/ui/next-frame.js."""
import os
import re
import unittest

from mctl import policy, server, themes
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
        # the way back is a link that needs no script: the classic panel keeps the choice of itself at #classic (D178).
        # Setup has it (Play is built: D156 to D158; the Library: D159; Control: D161)
        self.assertEqual(len(re.findall(r'href="/#classic" data-classic', text)), 1)
        self.assertIn("var chose = location.hash === '#classic';", read("app.js"))
        # a page of Setup that is not built here opens the classic page for one visit, and keeps the choice (D162)
        self.assertNotRegex(text, r'href="/#classic=[^"]*" data-classic')
        self.assertIn("var visit = /^#classic=([a-z]+(?:\\/[a-z]+)?)$/.exec(location.hash);", read("app.js"))
        self.assertIn("(visit || chose ? Promise.resolve(false) : nextPanelWanted(''))", read("app.js"))

    def test_the_new_panel_is_the_default_on_every_board_and_the_choice_has_two_values(self):
        app, nxt = read("app.js"), read("next.js")
        # one stored choice: "classic", "next", or nothing (any other value counts as nothing) for the node's default
        self.assertIn("return v === 'classic' || v === 'next' ? v : null;", app)
        # every board opens it with no choice kept, a Pi 3 too (D179): the board is no longer asked for
        self.assertIn("if (panelChoice() === 'classic') return Promise.resolve(false);", app)
        self.assertNotIn("board !== 'pi3'", app)
        self.assertNotIn("not yet made for a Pi 3", app)
        # /#classic and the new panel's links keep "classic"; the classic Setup card keeps "next"; nothing removes it
        self.assertIn("localStorage.setItem(PANEL_KEY, 'classic')", app)
        self.assertIn("localStorage.setItem(PANEL_KEY, 'next')", app)
        self.assertIn("localStorage.setItem(PANEL_KEY, 'classic')", nxt)
        self.assertNotIn("removeItem(PANEL_KEY)", app + nxt)
        # support through the tunnel that is not signed in stays here, with its Remote support screen
        self.assertIn("(S.remote || visit || chose ? Promise.resolve(false) : nextPanelWanted(keep))", app)
        # a node without the new page (an older release after a rollback) answers the HEAD with 404: classic
        self.assertIn("fetch('/next.html', { method: 'HEAD', credentials: 'same-origin' })", app)
        self.assertIn("if (!r || !r.ok) return false;", app)
        # the card in the classic Setup is "New panel", no longer a preview; the new panel's way back stays "Classic panel"
        self.assertIn("h('h2', { text: 'New panel' })", app)
        self.assertIn("id: 'newpanel', text: 'New panel',", app)
        self.assertNotIn("(preview)", app)
        self.assertIn("<b>Classic panel</b>", read("next.html"))
        self.assertNotIn("preview of the new panel", read("next.html"))

    def test_an_owner_refused_for_the_secure_connection_gets_its_own_screen(self):
        page, nxt = read("next.html"), read("next.js")
        # the 403 of the https-only gate (D79), with its https field, at any time: the screen in the Connect frame
        self.assertIn('<section class="nx-connect" id="nxsecure" aria-labelledby="nxname" hidden>', page)
        self.assertIn("if (r.status === 403 && path !== '/api/pair' && data && typeof data === 'object' && 'https' in data) secureOnly(data);", nxt)
        # a link only for an https:// address
        self.assertIn("var link = httpsOf(d.https), a = $('nxsecurelink');", nxt)
        # the classic page says its https notice only once it stays (D178)
        self.assertIn("if (r.status === 403 && data && data.https && !S.booting) httpsNotice(data);", read("app.js"))
        # the new panel without its script: load.js's notice has the way to the classic panel
        self.assertIn("back.href = '/#classic';", read("load.js"))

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
            routes = set(re.findall(r'\("(GET|POST)", "(/api/[a-z/-]+)"\)', f.read()))
        asked = set(re.findall(r"api\('(GET|POST)', '(/api/[a-z/-]+)'", read("next.js")))
        asked |= {("POST", path) for path in re.findall(r"(?:act|itemPost)\('(/api/[a-z/]+)'", read("next.js"))}
        asked |= {("POST", path) for path in re.findall(r"ctlSend\([^,]+, '(/api/[a-z/]+)'", read("next.js"))}
        asked |= {("POST", path) for path in re.findall(r"setSend\([^,]+, '(/api/[a-z/-]+)'", read("next.js"))}
        asked |= {("POST", path) for path in re.findall(r"miPost\('(/api/[a-z/]+)'", read("next.js"))}      # (Controllers, D170)
        asked |= {("GET", path) for path in re.findall(r"setRead\('[a-z]+', '(/api/[a-z/-]+)'", read("next.js"))}
        module = ("POST", "/api/modules/scheduler")       # (one module's switch: the node names its routes /api/modules/*)
        self.assertIn(module, asked)
        self.assertIn(("POST", api_mod.Api.MODULE_ROUTE), {(m, p) for m, p in routes} | {("POST", "/api/modules/*")})
        asked.discard(module)
        self.assertEqual(asked, {("GET", "/api/hello"), ("POST", "/api/pair"),       # (Connect, D174)
                                 # Ask to join, the asking side and the Owner's (D176)
                                 ("POST", "/api/access/ask"), ("POST", "/api/access/ask/wait"), ("POST", "/api/access/ask/cancel"),
                                 ("POST", "/api/access/asks/answer"), ("POST", "/api/access/asks/switch"), ("POST", "/api/access/asks/pause"),
                                 ("GET", "/api/status"), ("GET", "/api/health"), ("GET", "/api/nodes"), ("POST", "/api/handover/ticket"),
                                 ("POST", "/api/control"), ("POST", "/api/fade"), ("POST", "/api/blackout"),
                                 # Play, Live: the pads, their sources, the transition (the volume is /api/control)
                                 ("GET", "/api/pads"), ("POST", "/api/pads"), ("POST", "/api/play"), ("POST", "/api/mix"),
                                 ("GET", "/api/media"), ("GET", "/api/shaders"), ("GET", "/api/ndi"),
                                 # the Library (D159): its lists, what the node says of a file, Add, Rename and Delete
                                 ("GET", "/api/inputs"), ("POST", "/api/media/info"), ("POST", "/api/shaders"), ("POST", "/api/media/rename"),
                                 # Play, FX (D160): slot 1, the slots of the chain, the Strobe and its hold
                                 ("GET", "/api/effects"), ("POST", "/api/effects"), ("POST", "/api/effects/values"),
                                 ("GET", "/api/effects/chain"), ("POST", "/api/effects/chain"),
                                 ("GET", "/api/strobe"), ("POST", "/api/strobe"), ("POST", "/api/strobe/hold"), ("POST", "/api/strobe/renew"),
                                 # Play, Controls (D167): the values of the shader that plays, its presets, the one sound mapping
                                 ("POST", "/api/shaders/values"), ("POST", "/api/shaders/preset"), ("POST", "/api/shaders/presets"),
                                 ("GET", "/api/sound"), ("POST", "/api/sound/map"),
                                 # Control (D161): the presets and the projectors, a preset applied, a projector switched or asked again
                                 ("GET", "/api/room"), ("GET", "/api/projectors"), ("POST", "/api/room/scene"), ("POST", "/api/projector"),
                                 # Setup (D162): Startup, Schedule with the node's clock and zone, Updates, System
                                 ("GET", "/api/modules"), ("GET", "/api/autostart"), ("POST", "/api/autostart"), ("POST", "/api/autostart/test"),
                                 ("GET", "/api/schedule"), ("POST", "/api/schedule"), ("GET", "/api/system"), ("POST", "/api/system/clock"),
                                 ("GET", "/api/timezone"), ("POST", "/api/timezone"), ("GET", "/api/system/update"), ("POST", "/api/system/update"),
                                 ("POST", "/api/system/update/rollback"), ("POST", "/api/player/restart"),
                                 ("POST", "/api/access/screen"), ("POST", "/api/logout"),
                                 # Setup (D163): Projectors, Presets (and the streams a preset may play), Users and access, Network
                                 ("POST", "/api/projectors"), ("POST", "/api/room"), ("GET", "/api/streams"),
                                 ("GET", "/api/access"), ("POST", "/api/access/code"), ("POST", "/api/access/controller"),
                                 ("GET", "/api/devices"), ("POST", "/api/devices/invite"), ("POST", "/api/devices/revoke"),
                                 ("POST", "/api/pin/show"), ("POST", "/api/pin/rotate"), ("POST", "/api/pin/unlock"), ("POST", "/api/guests"),
                                 ("GET", "/api/network"), ("POST", "/api/network/plan"), ("POST", "/api/network/apply"),
                                 ("POST", "/api/network/confirm"), ("POST", "/api/network/revert"), ("POST", "/api/network/scan"),
                                 # Setup, Advanced (D169): the picture and the test pattern, FX files, the output and the AV output,
                                 # the sound output and its test tone, what Audio-reactive listens to, Tap and Ableton Link
                                 ("POST", "/api/testpattern"), ("POST", "/api/effects/library"), ("GET", "/api/output"), ("POST", "/api/output"),
                                 ("POST", "/api/output/av"), ("GET", "/api/audio"), ("POST", "/api/audio"), ("POST", "/api/testtone"),
                                 ("POST", "/api/sound"), ("POST", "/api/sound/source"), ("POST", "/api/tempo/tap"), ("POST", "/api/tempo/link"),
                                 # Setup, Advanced (D170): Inputs (what the node looks for of NDI, its sound, a source pads may
                                 # hold), Controllers (MIDI, a control learned and mapped, the lights), This node (the screen mode
                                 # tried and kept, the renderer, the stats on the output)
                                 ("POST", "/api/ndi"), ("GET", "/api/midi"), ("POST", "/api/midi"), ("POST", "/api/midi/learn"),
                                 ("POST", "/api/midi/map"), ("POST", "/api/midi/lights"), ("GET", "/api/screen"), ("POST", "/api/screen"),
                                 ("POST", "/api/screen/confirm"), ("POST", "/api/screen/revert"), ("GET", "/api/renderer"), ("POST", "/api/renderer"),
                                 ("GET", "/api/stats-overlay"), ("POST", "/api/stats-overlay"),
                                 # Setup, Advanced (D172): Mapping and graphics (the mapping, the controllers' switch, the masks,
                                 # the graphics and the OSC switch), Other nodes (looking, the trust between nodes)
                                 ("GET", "/api/mapper"), ("POST", "/api/mapper"), ("POST", "/api/mapper/remote"), ("GET", "/api/overlay"),
                                 ("POST", "/api/overlay"), ("GET", "/api/graphics"), ("POST", "/api/graphics"), ("POST", "/api/graphics/remote"),
                                 ("POST", "/api/nodes/discovery"), ("GET", "/api/fleet"), ("POST", "/api/fleet/accept"), ("POST", "/api/fleet/list"),
                                 ("POST", "/api/fleet/accepted/look"), ("POST", "/api/fleet/accepted"), ("POST", "/api/fleet/accepted/remove"),
                                 ("POST", "/api/fleet/remove"), ("POST", "/api/fleet/allow"), ("POST", "/api/fleet/allow/by")})
        self.assertEqual(asked - routes, set())
        # every address of the node the script names (some are chosen by the kind of an item) is a route of the node, or
        # one the server answers itself
        named = set(re.findall(r"'(/api/[a-z/.-]+)'", code(read("next.js"))))
        outside = {path for _, path in policy.OUTSIDE}
        self.assertEqual(named - {path for _, path in routes} - outside - {"/api/modules/scheduler"}, set())
        for path in ("/api/system/reboot", "/api/system/poweroff"):          # (Restart the node and Power off, sent from one row maker)
            self.assertIn(("POST", path), routes)
            self.assertIn(path, named)
        self.assertIn("/api/system/update/upload", named)       # (the server's own route, the file is the body)
        self.assertEqual(policy.OUTSIDE[("POST", "/api/system/update/upload")], "full")
        self.assertIn("/api/media/delete", named)
        self.assertIn("/api/shaders/play", named)
        self.assertIn("/api/strobe/release", named)       # (sent with keepalive, so it reaches the node as the page goes)
        # the pictures of clips and stills (D166): an <img> of the server's own route, for whoever lists the library
        self.assertIn("'/api/media/thumb?name=' + encodeURIComponent(file) + '&v=' + key", read("next.js"))
        self.assertEqual(policy.OUTSIDE[("GET", "/api/media/thumb")], "view")

    def test_play_has_the_now_panel_two_pages_and_the_pads_and_no_beat_sync(self):
        text = read("next.html")
        play = text[text.index('id="nx-play"'):text.index('id="nx-library"')]
        for part in ("nxnow", "nxtile", "nxnowname", "nxnowstate", "nxnowtc", "nxnowbar", "nxnownext", "nxmore", "nxmorebox",
                     "nxtrans", "nxtranscut", "nxtransx", "nxtransmore", "nxtranstime", "nxvol", "nxmode", "nxbank", "nxpads"):
            self.assertEqual(play.count('id="%s"' % part), 1, part)
        self.assertEqual(re.findall(r'data-m="(\w+)"[^>]*>([^<]+)<', play), [("live", "Live"), ("fx", "FX"), ("controls", "Controls")])
        self.assertEqual(re.findall(r'class="nx-mode" id="nxm-(\w+)"( hidden)?>', play), [("live", ""), ("fx", " hidden"), ("controls", " hidden")])
        self.assertNotIn("comes in a later piece", play)
        # More is closed in the page as served, and nothing in the Now panel is a chip
        self.assertRegex(play, r'id="nxmore" aria-expanded="false"')
        self.assertRegex(play, r'id="nxmorebox" hidden')
        self.assertNotIn("nx-chip", play)
        # the transitions are the ones the node names in its status: no list of them in the page, and no Beat sync anywhere
        self.assertEqual(re.findall(r'data-t="([a-z-]+)"', play), ["cut", "crossfade"])
        for name in ("next.html", "next.js"):
            self.assertNotRegex(read(name), r"(?i)beat.?sync")
        js = read("next.js")
        self.assertIn("mix.transitions", js)
        self.assertIn("pl.volume_max", js)
        # the selector of a pad: Cancel and Save at the top, the four kinds, the three endings of the node, Clear asks in place
        sheet = text[text.index('id="nxpadsheet"'):]
        self.assertLess(sheet.index('id="nxpadcancel"'), sheet.index('id="nxpadsave"'))
        self.assertLess(sheet.index('id="nxpadsave"'), sheet.index('id="nxpadkinds"'))
        self.assertEqual(re.findall(r'data-k="(\w+)"[^>]*>([^<]+)<', sheet), [("clips", "Clips"), ("stills", "Stills"), ("inputs", "Inputs"), ("shaders", "Shaders")])
        from mctl import api as api_mod
        with open(api_mod.__file__, encoding="utf-8") as f:       # what POST /api/pads takes as a pad's ending
            endings = re.search(r'if ending not in \(("loop", "stop", "hold")\):\s+raise bad\("a pad ends with', f.read())
        self.assertIsNotNone(endings)
        self.assertEqual(re.findall(r'data-e="(\w+)"', sheet), re.findall(r'"(\w+)"', endings.group(1)))
        self.assertRegex(sheet, r'id="nxpadask"[^>]* hidden>')
        # the preset of Shaders stands in the row of a clip's ending, which a shader does not have, so no row is kept
        # empty between the header and the list (D163); the pads' description of the ways to the selector is in the page
        # and shown nowhere
        row = sheet[sheet.index('id="nxpadrow"'):sheet.index('id="nxpadask"')]
        self.assertRegex(row, r'<label class="nx-sl" id="nxpadpresetrow" for="nxpadpreset" hidden>')
        self.assertLess(row.index('id="nxpadpresetrow"'), row.index('id="nxpadend"'))
        self.assertIn("$('nxpadend').hidden = s.kind === 'shaders';", read("next.js"))
        self.assertRegex(play, r'<p id="nxpadhow" hidden>Hold the pad, or open its context menu, to choose its source\.</p>')

    def test_the_library_has_its_kinds_add_at_the_top_and_an_item_popup(self):
        text = read("next.html")
        lib = text[text.index('id="nx-library"'):text.index('id="nx-control"')]
        self.assertEqual(re.findall(r'data-k="(\w+)"[^>]*>([^<]+)<', lib), [("clips", "Clips"), ("stills", "Stills"), ("inputs", "Inputs"), ("shaders", "Shaders")])
        # where the files are first, then the kinds, then Add and Refresh, then the line kept for what Add says, then the list
        order = [lib.index('id="%s"' % part) for part in ("nxstore", "nxlibkinds", "nxlibadd", "nxlibpaste", "nxlibrefresh", "nxlibmsg", "nxliblist")]
        self.assertEqual(order, sorted(order))
        self.assertRegex(lib, r'<input type="file" id="nxlibfile" multiple hidden ')
        self.assertNotIn("data-classic", lib)
        item = text[text.index('id="nxitem"'):]
        self.assertRegex(item, r'^id="nxitem" role="dialog" aria-modal="true" aria-labelledby="nxitemhead" hidden>')
        order = [item.index('id="%s"' % part) for part in ("nxitemclose", "nxitemplay", "nxitemaddrow", "nxitemedit", "nxitemnamerow", "nxitemask", "nxitemmsg", "nxitemfacts")]
        self.assertEqual(order, sorted(order), "the controls at the top, what the node says of the item under them")
        # the pad is picked from menus; the one field to type in is a new name, which the node cannot know
        add = item[item.index('id="nxitemaddrow"'):item.index('id="nxitemedit"')]
        self.assertEqual(re.findall(r'<select[^>]* id="(\w+)"', add), ["nxitembank", "nxitempad"])
        # (and in Setup: an old start script's name and a schedule entry's note, D162)
        # (and the names and addresses of Setup's projectors, presets, groups and network, D163: things the node cannot know)
        # (and the name of a new preset of a shader on Play's Controls, D167)
        # (and an NDI address, group or discovery server to add on Inputs, D170: the node does not know it before it asks)
        # (and the name a mapping is saved as, and another node's fingerprint typed back as read on that node, D172: the
        # check is the person's reading, so it is never filled in from the node's answer)
        # (and on Connect, D174: the device's name and a recovery code, which only the person has)
        # (and of pasted shader code, D184: its name, its address and its author)
        self.assertEqual(re.findall(r'<input type="text"[^>]* id="(\w+)"', text), ["nxdevname", "nxshname", "nxstpreset", "nxnetssid", "nxnetaddr", "nxnetgw", "nxnetdns", "nxintext",
                                                                                 "nxmpname", "nxotprint", "nxotallowprint", "nxitemname", "nxspname", "nxspsource", "nxspcredit",
                                                                                 "nxscpreset", "nxsclabel", "nxpjname", "nxpjhost", "nxpjport", "nxpsname", "nxgpname",
                                                                                 "nxreccode"])
        self.assertEqual(re.findall(r'<input type="password"[^>]* id="(\w+)"', text), ["nxnetpass", "nxpjpw"])
        for row in ("nxitemnamerow", "nxitemask"):
            self.assertRegex(item, r'id="%s"[^>]* hidden>' % row)
        # the delete question: the confirming Delete first, Keep last (where the opening Delete was), and two lines
        ask = item[item.index('id="nxitemask"'):item.index('id="nxitemmsg"')]
        order = [ask.index('id="%s"' % part) for part in ("nxitemdelyes", "nxitemaskwhat", "nxitemaskwhy", "nxitemkeep")]
        self.assertEqual(order, sorted(order), "Keep stands where the opening Delete was, so a double tap keeps")
        # the first release is what the node does today: no playlists, no energy (the pictures of the files came with D166)
        js = read("next.js")
        part = js[js.index("// ---- Library"):js.index("// ---- start")]
        for words in (lib + item, part):
            self.assertNotRegex(words, r"(?i)play next|playlist|energy")
        self.assertIn("var ASK_MS = 20000;", js)
        self.assertIn("var ASK_GUARD_MS = 500;", js)
        # a selector built from a key is escaped by the browser's own rule, never by hand
        self.assertNotIn(".replace(/[\"\\\\]/g", part)
        self.assertEqual(part.count("[data-key=\"' + CSS.escape("), 2)

    def test_the_library_adds_files_by_the_route_the_server_answers_and_the_types_the_node_takes(self):
        from mctl import mediadrive
        js = read("next.js")
        self.assertIn("var UPLOAD = '/api/media/upload';", js)
        self.assertEqual(policy.OUTSIDE[("POST", "/api/media/upload")], "live")
        accept = dict(re.findall(r"(clips|stills|shaders): '([^']+)'", js[js.index("var ACCEPT"):js.index("var ONE")]))

        def ends(k):
            return {x for x in accept[k].split(",") if x.startswith(".")}
        self.assertEqual(ends("stills"), set(mediadrive.IMAGE_EXTENSIONS))
        self.assertEqual(ends("clips"), set(mediadrive.VIDEO_EXTENSIONS + mediadrive.AUDIO_EXTENSIONS))
        self.assertEqual(ends("shaders"), {".fs"})

    def test_paste_code_takes_what_the_node_takes_and_offers_its_licences(self):
        from mctl import shaderpaste
        text, js = read("next.html"), read("next.js")
        self.assertRegex(text, r'id="nxlibpaste"[^>]* hidden>Paste code</button>')
        sheet = text[text.index('id="nxsppaste"'):text.index('id="nxfxsheet"')]
        self.assertRegex(sheet, r'^id="nxsppaste" role="dialog" aria-modal="true" aria-labelledby="nxsphead" hidden>')
        order = [sheet.index('id="%s"' % part) for part in ("nxspcancel", "nxspadd", "nxspmsg", "nxspname", "nxspask", "nxspcode", "nxspsource", "nxspcredit", "nxsplicence")]
        self.assertEqual(order, sorted(order), "Cancel and Add at the top, Name and Code first")
        self.assertEqual(re.findall(r'<option value="([a-z0-9-]+)"(?: selected)?>', sheet), list(shaderpaste.LICENCES))
        self.assertEqual(re.findall(r'<option value="([a-z0-9-]+)" selected>', sheet), ["none"])
        for field in ("nxspsource", "nxspcredit"):
            self.assertRegex(sheet, r'id="%s" maxlength="%d"' % (field, shaderpaste.MAX_FIELD))
            self.assertRegex(sheet, r'id="%sm"[^>]*>[^<]*Needed for Shadertoy code only<' % field)
        # the words of the node that the panel goes by: the field a 400 starts with, and the two kinds of 409
        with open(shaderpaste.__file__, encoding="utf-8") as f:
            node = f.read()
        for word in ("Source is missing", "Credit is missing", "Licence must be"):
            self.assertIn('"%s' % word, node)
        with open(os.path.join(os.path.dirname(shaderpaste.__file__), "shaders.py"), encoding="utf-8") as f:
            node = f.read()
        for word in ('"Name is missing', '"a shader with that name already exists"', "is the name of a bundled shader"):
            self.assertIn(word, node)
        part = js[js.index("// ---- Library: Paste code"):js.index("// ---- Library: an opened item")]
        for word in ("(Name|Source|Credit|Licence)", "/already exists/", "/name of a bundled shader/"):
            self.assertIn(word, part)
        self.assertNotRegex(part, r"\b(confirm|alert|prompt)\(")

    def test_control_has_what_needs_attention_the_presets_and_the_projectors(self):
        text = read("next.html")
        ctl = text[text.index('id="nx-control"'):text.index('id="nx-setup"')]
        self.assertEqual(re.findall(r'<h2 class="nx-cap" id="\w+">([^<]+)<', ctl), ["Needs attention", "Presets", "Projectors"])
        self.assertNotIn("data-classic", ctl)
        # the lines the node's answers go in are there before any answer (no shift), and are read out
        for line in ("nxpresetmsg", "nxprojmsg"):
            self.assertRegex(ctl, r'<div class="nx-padmsg" id="%s" role="status" aria-live="polite"></div>' % line)
        # All off asks in place: the question stands where All on and All off are, the confirm first, Keep last (where
        # All off was), hidden until asked
        self.assertEqual(re.findall(r'<button type="button" class="nx-btn" id="(\w+)">', ctl), ["nxallon", "nxalloff"])
        ask = ctl[ctl.index('id="nxallask"'):]
        self.assertRegex(ask, r'^id="nxallask" role="group" aria-labelledby="nxallaskq" hidden>')
        self.assertEqual(re.findall(r'<button type="button" class="nx-btn[^"]*" id="(\w+)"', ask), ["nxallyes", "nxallkeep"])
        js = read("next.js")
        # the confirm takes no tap at first, and no answer is a no; a Guest's switch-off goes again with the node's token
        self.assertIn("Date.now() - q.at < ASK_GUARD_MS", js)
        self.assertIn("if (C.ask === me) ctlAskBack(q.no); }, ASK_MS)", js)
        self.assertIn("r.status === 409 && c && typeof c.token === 'string'", js)
        # through remote support nothing is switched off: the node's own rule (D99), said before it is sent
        from mctl import api as api_mod
        self.assertIn("off", api_mod.Api.PROJECTOR_REMOTE_DENY)
        self.assertIn("'off' && remote ? REMOTE_OFF", js)

    def test_setup_has_basics_and_advanced_in_plain_view_and_its_pages(self):
        text = read("next.html")
        setup = text[text.index('id="nx-setup"'):text.index('</main>')]
        rows = lambda part: re.findall(r'class="nx-row(?: nx-wait)?" id="nx(?:set|adv)-(\w+)"[^>]*>\s*<span class="nx-n"><b(?: id="[\w-]+")?>([^<]+)</b>',
                                       setup[setup.index('id="%s"' % part):])
        basics = rows("nxbasics")[:8]
        self.assertEqual([n for _, n in basics], ["Projectors", "Presets", "Schedule", "Users and access", "Startup", "Network", "Updates", "System"])
        advanced = rows("nxadvanced")[:8]
        self.assertEqual([n for _, n in advanced], ["Output and effects", "Mapping and graphics", "Inputs", "Controllers", "Audio and tempo",
                                                    "Shaders and Auto", "Other nodes", "This node"])
        self.assertNotIn("<details", setup)            # Advanced is not hidden or folded
        self.assertNotIn("aria-expanded", setup)
        # the pages built here are buttons; every other row is a link to that page of the classic panel, and says so
        built = re.findall(r'<button type="button" class="nx-row(?: nx-wait)?" id="nxset-(\w+)" data-page="(\w+)">', setup)
        self.assertEqual([b for b, _ in built], ["projectors", "presets", "schedule", "access", "startup", "network", "updates", "system",
                                                 "output", "mapping", "inputs", "controllers", "audio", "shaders", "others", "node"])
        self.assertTrue(all(b == p for b, p in built))
        links = re.findall(r'<a class="nx-row" id="nx(?:set|adv)-\w+" href="/#classic=([a-z/]+)" data-visit>.*?<span class="nx-chev">(\w+)</span>', setup, re.S)
        self.assertEqual(links, [])            # every row is a page here since D172: none is marked Classic
        # each new page ends with one row to its classic page, for what is rare or risky there (D163)
        more = re.findall(r'<a class="nx-row" id="(nx\w+more)" href="/#classic=([a-z/]+)" data-visit>', setup)
        self.assertEqual(more, [("nxpjmore", "projectors"), ("nxpsmore", "room"), ("nxacmore", "access"), ("nxnetmore", "network"),
                                ("nxoutmore", "shape/picture"), ("nxaumore", "soundin"), ("nxshfmore", "vibes"),
                                ("nxinmore", "ndi"), ("nxmimore", "midi"), ("nxmpmore", "mapping"), ("nxndmore", "screen"), ("nxsymore", "health")])
        for page, _ in links:          # each names a classic page (or a screen of an area) that exists
            if "/" in page:
                self.assertIn("'%s'" % page.split("/")[1], read("app.js"))
            else:
                self.assertRegex(read("app.js"), r"\{ id: '%s'," % page)
        # every row of a page to the classic panel (DMX, OSC, Remote support, Backup and reset, Look, D170) names a classic
        # page that exists, and the visit knows its role
        visits = re.search(r"var VISITS = \{(.*?)\};", read("next.js"), re.S).group(1)
        for page in re.findall(r'<a class="nx-row" id="nx\w+" href="/#classic=([a-z]+)" data-visit>', setup):
            self.assertRegex(read("app.js"), r"\{ id: '%s'," % page)
            self.assertRegex(visits, r"\b%s: \{ role: '(view|live|op|full)'" % page)
        for p in ("startup", "schedule", "updates", "system", "projectors", "presets", "access", "network", "output", "audio", "shaders",
                  "inputs", "controllers", "node", "mapping", "others"):
            self.assertRegex(setup, r'<div class="nx-pg" id="nxpg-%s" hidden>' % p)
        # the note stands on the list only, not under a page
        self.assertEqual(setup.count('id="nxsetnote"'), 1)
        self.assertLess(setup.index('id="nxsetlist"'), setup.index('id="nxsetnote"'))
        self.assertLess(setup.index('id="nxsetnote"'), setup.index('id="nxsetpage"'))
        # Startup: Cancel and Save at the top, then the line kept for what they say; the options directly under the
        # choice, in a box that keeps no room of its own (D182); the values the node knows (clips, pads, seconds) are menus
        st = setup[setup.index('id="nxpg-startup"'):setup.index('id="nxpg-schedule"')]
        order = [st.index('id="%s"' % k) for k in ("nxstcancel", "nxstsave", "nxstmsg", "nxstmode", "nxstopts", "nxsttry", "nxstlast")]
        self.assertEqual(order, sorted(order))
        self.assertEqual(re.findall(r'<select id="(\w+)"', st), ["nxstmode", "nxstfile", "nxstpad", "nxstseconds", "nxstshuffle", "nxstloop", "nxstdelay"])
        self.assertNotRegex(read("next.css"), r"\.nx-opts(\.\w+)* \{[^}]*min-height")
        self.assertIn("optsFit($('nxstopts'));", read("next.js"))
        from mctl import autostart, scheduler
        self.assertEqual(sorted(re.findall(r'<option value="(\w+)">', st[:st.index('id="nxstopts"')])), sorted(autostart.MODES))
        js = read("next.js")
        self.assertIn("if (mode === 'off') f = stOf({ mode: 'off', delay: 0 });", js)        # Nothing clears the rest
        self.assertEqual(max(int(x) for x in re.search(r"var ST_DELAYS = \[([0-9, ]+)\]", js).group(1).split(",")), autostart.MAX_DELAY)
        # Schedule: Add at the top, the entry popup with Cancel and Save side by side at its top, its actions the node's
        sc = setup[setup.index('id="nxpg-schedule"'):setup.index('id="nxpg-updates"')]
        self.assertLess(sc.index('id="nxscadd"'), sc.index('id="nxsclist"'))
        sheet = text[text.index('id="nxscsheet"'):]
        hd = sheet[:sheet.index("</div>")]
        self.assertLess(hd.index('id="nxsccancel"'), hd.index('id="nxscsave"'))
        actions = re.findall(r'<option value="(\w+)">', sheet[sheet.index('id="nxscaction"'):sheet.index("</select>")])
        self.assertEqual(sorted(actions), sorted(scheduler.ACTIONS))
        # a question in place: the confirming button first, Keep last; no answer is a no; the guard
        self.assertIn("me.timer = setTimeout(function () { if (T.ask === me) setAskBack(q.no); }, ASK_MS);", js)
        self.assertIn("if (!q || Date.now() - q.at < ASK_GUARD_MS) return;", js)
        ask = js[js.index("function askRow(q)"):js.index("function actRow(o)")]
        self.assertLess(ask.index("row.appendChild(yes);"), ask.index("row.appendChild(keep);"))
        # Updates and System send what the node asks for
        self.assertIn("{ source: source, version: b.version, confirm: 'update' }", js)
        self.assertIn("{ version: prev.version, confirm: 'rollback' }", js)
        self.assertIn("setSend(a[6], a[5], { confirm: a[6] }", js)

    def test_the_script_and_the_node_agree_on_what_a_still_is(self):
        from mctl import mediadrive
        found = re.search(r"var IMAGE = /\\.\(([^)]+)\)\$/i;", read("next.js"))
        self.assertIsNotNone(found)
        mine = set(found.group(1).replace("jpe?g", "jpg|jpeg").split("|"))
        self.assertEqual(mine, {e.lstrip(".") for e in mediadrive.IMAGE_EXTENSIONS})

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
        # the panel is a size container (see the top of the sheet): only the panel itself and the status bar's bar,
        # which is outside it, are pinned to the window (D164); nothing in the panel is
        fixed = [sel.strip() for sel in re.findall(r"([^{}]+)\{[^{}]*position:\s*fixed", css)]
        self.assertEqual(fixed, [".nx-sbar", ".nx"])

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
            # the status bar style is "default" in every look, on both pages (J-202): the page starts under the bar
            self.assertEqual(mine.meta["apple-mobile-web-app-status-bar-style"], ["default"], name)
            self.assertEqual(theirs.meta["apple-mobile-web-app-status-bar-style"], ["default"], name)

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


class SetupBasicsTwoTest(unittest.TestCase):
    """Projectors, Presets, Users and access and Network (D163): what the files hold; the browser test holds the rest."""

    def test_each_page_has_its_add_at_the_top(self):
        text = read("next.html")
        for page, first in (("projectors", "nxpjadd"), ("presets", "nxpsadd"), ("access", "nxactop"), ("network", "nxnettop"),
                            ("mapping", "nxmpnamebox"), ("others", "nxotadd")):      # (Save and Add a mask, Add a node: D172)
            pg = text[text.index('id="nxpg-%s"' % page):]
            pg = pg[:pg.index('<div class="nx-pg"') if '<div class="nx-pg"' in pg[1:] else len(pg)]
            ids = re.findall(r' id="(\w+)"', pg)
            self.assertEqual(ids[0], first, page + ": its Add or its actions come first, under the title")

    def test_the_popups_have_cancel_and_save_at_the_top(self):
        text = read("next.html")
        for sheet, cancel, save in (("nxpjform", "nxpjcancel", "nxpjsave"), ("nxpjnames", "nxpjnamescancel", "nxpjnamessave"),
                                    ("nxpsform", "nxpscancel", "nxpssave"), ("nxgpform", "nxgpcancel", "nxgpsave")):
            part = text[text.index('id="%s"' % sheet):]
            head = part[:part.index('</div>')]
            self.assertIn('id="%s"' % cancel, head, sheet)
            self.assertIn('id="%s"' % save, head, sheet)
            self.assertLess(head.index(cancel), head.index(save))
        part = text[text.index('id="nxpjctl"'):]
        self.assertIn('id="nxpjctlclose"', part[:part.index('</div>\n    <div class="nx-padmsg"')])

    def test_the_pin_is_shown_no_longer_than_in_the_classic_panel(self):
        ms = lambda name: int(re.search(r"var PIN_SHOW_MS = (\d+);", read(name)).group(1))
        self.assertEqual(ms("next.js"), ms("app.js"))
        js = read("next.js")
        self.assertIn("T.pinTimer = setTimeout(function () { T.pin = null; drawSetup(); }, PIN_SHOW_MS);", js)
        self.assertNotIn("localStorage.setItem('mctl.pin", js)

    def test_the_network_keeps_the_servers_revert_and_reads_a_waiting_change_each_second(self):
        js = read("next.js")
        self.assertIn("'/api/network/apply'", js)
        self.assertIn("'/api/network/revert'", js)
        self.assertIn("'/api/network/confirm'", js)
        # (the confirmation is refused through remote support, as the node refuses it, and said before it is sent)
        from mctl import support
        self.assertIn(("POST", "/api/network/confirm"), support.REMOTE_DENY)
        self.assertIn("'Not through remote support: someone at the studio confirms it.'", js)

    def test_names_take_what_the_node_takes_and_the_network_uses_its_terms(self):
        from mctl import room
        text = read("next.html")
        for field in ("nxpsname", "nxgpname"):
            self.assertIn('id="%s" maxlength="%d"' % (field, room.NAME_MAX), text, field)
        for row, words in (("nxnetprefixrow", "Prefix length"), ("nxnetgwrow", "Gateway"), ("nxnetdnsrow", "DNS servers")):
            self.assertRegex(text, r'id="%s" for="\w+" hidden><span>%s</span>' % (row, words))
        js = read("next.js")
        self.assertIn("['linklocal', 'Link-local (direct cable)'], ['share', 'DHCP server']", js)
        for word in ("Router", "Name servers", "Serve addresses", "Direct cable'"):
            self.assertNotIn(word, text + js, word)

    def test_nothing_secret_stays_in_a_page_that_is_left(self):
        js = read("next.js")
        self.assertIn("function pgLeave() { pgHideAll(); acForget(); miLeave(); mpLeave(); otLeave(); }", js)
        self.assertIn("['nxacpin', 'nxaclink', 'nxaccodes'].forEach(function (id) { var b = $(id); b.textContent = ''; b.removeAttribute('data-sig'); });", js)
        self.assertIn("window.addEventListener('pagehide', function () { acForget(); miLeave(); mpLeave(); otLeave(); });", js)
        # (nor a MIDI learn started there, D170: the node is told to stop when the page, the tab or the browser tab is left;
        # nor the outlines on the display turned on there, D172)
        self.assertIn("if (document.visibilityState === 'hidden') { strobeLetGo(); miLeave(); mpLeave(); return; }", js)
        self.assertIn("api('POST', '/api/midi/learn', { start: false }, SET_POST_MS);", js)
        # (the outlines' Off goes out with keepalive, so it is sent on a reload, a closed tab or another page too)
        self.assertIn("fetch('/api/mapper', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-MCTL-Request': '1' },", js)
        self.assertIn("body: JSON.stringify({ action: 'edit', on: false }) }).catch(function () {});", js)
        self.assertIn("else if (on && T.mpWant === T.mpGen && mpHere()) T.mpEdit = true;", js)
        # (and another node's fingerprint, asked or typed, D172)
        self.assertIn("function otForget() { T.otGen++; T.otLook = null; T.otCarry = ''; $('nxotprint').value = ''; }", js)
        self.assertIn("function otLeave() { otForget(); T.otPick = ''; T.otAllow = ''; T.otAllowShown = null; $('nxotallowprint').value = ''; }", js)

    def test_no_dialog_of_the_browser_and_no_markup_written(self):
        js = code(read("next.js"))
        for word in ("confirm(", "prompt(", "alert("):
            self.assertNotRegex(js, r"(?<![\w.])" + re.escape(word), word)

    def test_the_back_key_and_the_way_back_from_a_classic_visit(self):
        js = read("next.js")
        self.assertIn("window.addEventListener('popstate'", js)
        self.assertIn("history[push ? 'pushState' : 'replaceState']", js)
        app = read("app.js")
        self.assertIn("h('a', { class: 'btn small', id: 'visitback', href: '/next.html#setup', text: 'Back to the new panel', onclick: visitLeave })", app)
        # (a visit from the new panel goes back in this tab's history; the mark is for this tab only)
        self.assertIn("sessionStorage.setItem('mctl.visit', '1')", js)
        self.assertIn("S.visitBack = sessionStorage.getItem('mctl.visit') === '1'; sessionStorage.removeItem('mctl.visit');", app)
        self.assertNotIn("localStorage.setItem('mctl.visit", js)
        self.assertIn("S.visit = visit[1];", app)
        self.assertRegex(app, r"supportBanner\(\), visitBanner\(\), tzBanner\(\),")


class SetupAdvancedThreeTest(unittest.TestCase):
    """Mapping and graphics, and Other nodes (D172): what the files hold; tests/ui/next-setup-advanced-3.js holds the rest."""

    def page(self, name):
        text = read("next.html")
        pg = text[text.index('id="nxpg-%s"' % name):]
        return pg[:pg.index('<div class="nx-pg"')]

    def test_the_two_pages_are_drawn_here_and_open_for_the_roles_the_classic_pages_did(self):
        js = read("next.js")
        self.assertIn("mapping: 'Mapping and graphics', others: 'Other nodes' };", js)
        self.assertIn("mapping: 'mapping and graphics are set by staff.' };", js)        # an Operator's and the Owner's, not support as an Operator
        self.assertRegex(js, r"var PAGE_VISIT = \{[^}]*others: 'nodes' \};")               # the Owner's, not through remote support
        self.assertIn("nodes: { role: 'full', local: true, owner: 'The owner adds other nodes.' },", js)
        # the node's own rules: what the pages send is refused to the roles the pages are greyed for
        from mctl import api as api_mod, support
        with open(api_mod.__file__, encoding="utf-8") as f:
            table = dict(re.findall(r'\("(?:GET|POST)", "(/api/[a-z/-]+)"\): \("(view|live|full)"', f.read()))
        for path in ("/api/mapper/remote", "/api/graphics/remote", "/api/nodes/discovery", "/api/fleet", "/api/fleet/accept", "/api/fleet/list",
                     "/api/fleet/accepted", "/api/fleet/accepted/look", "/api/fleet/accepted/remove", "/api/fleet/remove", "/api/fleet/allow", "/api/fleet/allow/by"):
            self.assertEqual(table[path], "full", path)
        for path in ("/api/mapper", "/api/overlay", "/api/graphics"):
            self.assertEqual(table[path], "live", path)
        for prefix in ("/api/fleet", "/api/nodes"):
            self.assertIn(prefix, support.REMOTE_DENY_PREFIX)

    def test_each_call_is_the_one_the_classic_panel_makes(self):
        js, app = read("next.js"), read("app.js")
        for mine, theirs in (("{ action: 'on', on: v }", "{ action: 'on', on: !d.on }"), ("{ action: 'edit', on: v }", "{ action: 'edit', on: !d.edit.on }"),
                             ("{ action: 'save', name: name }", "{ action: 'save', name: mapUi.name.trim() }"), ("{ action: 'load', name: n }", "{ action: 'load', name: pick.value }"),
                             ("{ action: 'delete', name: n }", "{ action: 'delete', name: name }"), ("{ action: 'remove', id: s.id }", "{ action: 'remove', id: x.id }"),
                             ("{ action: 'show', id: s.id, on: v }", "{ action: 'show', id: x.id, on: !x.on }"), ("{ action: 'source', id: s.id, source: +v }", "{ action: 'source', id: s.id, source: +shows.value }"),
                             ("{ mask: m.file, mask_on: v }", "{ mask: m.file, mask_on: !m.on }"), ("{ remove: m.file }", "{ remove: m.file }"),
                             ("{ id: it.id, on: v }", "{ id: it.id, on: !shown }"), ("{ all: false }", "{ all: false }"),
                             ("{ id: l.id, carry: T.otCarry, typed: typed }", "{ id: n.id, carry: carry, typed: typed.value }"),
                             ("{ n: x.n, epoch: x.epoch, typed: typed }", "{ n: x.n, epoch: x.epoch, typed: typed.value }"),
                             ("{ list: txt[0], sig: txt[1] }", "{ list: t[0], sig: t[1] }"), ("{ by: by }", "{ by: by }")):
            self.assertIn(mine, js, mine)
            self.assertIn(theirs, app, theirs)
        # the fleet list's two files are held to the node's own sizes (the classic panel lets a signature of 8192 bytes
        # through, which the node then refuses)
        from mctl import fleetlist
        self.assertEqual((fleetlist.MAX_BYTES, fleetlist.MAX_SIG_TEXT), (65536, 2048))
        self.assertIn("json[0].size > 65536 || sig[0].size > 2048", js)

    def test_what_is_left_to_the_classic_panel_is_one_row_away(self):
        mp, ot = self.page("mapping"), self.page("others")
        self.assertEqual(re.findall(r'<a class="nx-row" id="(\w+)" href="/#classic=([a-z/]+)" data-visit>', mp),
                         [("nxmpmaskorder", "shape/picture"), ("nxmpgfxedit", "graphics"), ("nxmpmore", "mapping")])
        self.assertEqual(re.findall(r'<a class="nx-row" id="(\w+)" href="/#classic=([a-z/]+)" data-visit>', ot),
                         [("nxotrender", "render"), ("nxotsync", "sync")])
        # what is picked from the node is a menu: the mask's picture, a node found, what someone from it gets, a removal
        js = read("next.js")
        for menu in ("nxmpmaskpick", "nxotpick", "nxotcarry", "nxotallowpick"):
            self.assertIn("selOf('%s'" % menu, js)
        # what is typed: the name a mapping is saved as (mapper.NAME) and the fingerprints read on the other node
        from mctl import mapper
        self.assertIn('id="nxmpname" maxlength="40"', mp)
        self.assertEqual(mapper.NAME.pattern, r"[A-Za-z0-9 _.\-]{1,40}")
        self.assertEqual(re.findall(r'<input type="text"[^>]* id="(\w+)"', ot), ["nxotprint", "nxotallowprint"])

    def test_what_takes_away_from_the_output_or_the_trust_asks_first_in_place(self):
        js = read("next.js")
        part = js[js.index("// ---- Setup, Advanced: Mapping and graphics, and Other nodes (D172) ----"):js.index("// ---- the back key (D163) ----")]
        for what in ("'Turn the mapping off?'", "'Show the outlines on the display?'", "'Load ' + n + '?'", "'Delete the saved mapping ' + n + '?'",
                     "'Remove ' + s.name + '?'", "'Hide ' + s.name + '?'", "'Turn the masks off?'", "'Take ' + m.file + ' out of the masks?'",
                     "'Replace ' + name + '?'", "'Stop accepting devices from other nodes?'", "'Stop looking for other nodes?'",
                     "'Stop trusting ' + n.name + ' here?'", "'Remove ' + n.name + ' from this cluster?'", "'Allow again everything ' + by + ' removed?'",
                     "'Load ' + json[0].name + '?'", "'Show Source ' + v + ' on ' + s.name + '?'", "'Turn ' + m.file + ' off?'"):
            self.assertIn("what: " + what, part, what)
        self.assertEqual(part.count("setAsk({"), 17)
        self.assertEqual(part.count("over: true"), 17)          # (laid over the rows under it: nothing moves)
        # the one mask shown, turned off, is asked as the masks off are; a source changed only while mapping is on
        self.assertIn("var only = ov.on && masks.filter(function (x) { return x.on; }).length === 1;", part)
        self.assertIn("if (!d.on) { go(); return; }", part)
        # the fleet list's question says what the list being loaded says of itself, not only the one held
        self.assertIn("why: (what ? 'It says it is ' + what + '. ' : '') + 'The node checks its signature first.", part)
        # Hide all is the emergency: never asked
        self.assertIn("press: function () { gfxPost({ all: false }, 'gfxall', 'Every graphic is hidden.'); }", part)
        # the nodes on the network are read on opening, after a change of trust and on Look again only (a read may scan)
        self.assertIn("if (T.otNodesWant) { T.otNodesWant = false; setRead('otn', '/api/nodes'", js)
        self.assertEqual(js.count("T.otNodesWant = true"), 2)      # (setOpen and otAgain)

    def test_the_message_lines_keep_two_lines_and_small_widths_wrap(self):
        css = read("next.css")
        self.assertRegex(css, r"#nxmpmsg, #nxotmsg \{ height: 32px;")
        self.assertIn("#nxpg-mapping .nx-act:not(.nx-advsel) .nx-n i, #nxpg-others .nx-act:not(.nx-advsel) .nx-n i {", css)
        for page in ("mapping", "others"):
            self.assertRegex(self.page(page), r'<div class="nx-padmsg" id="nx(mp|ot)msg" role="status" aria-live="polite"></div>')


class SetupAdvancedThreeFixesTest(unittest.TestCase):
    """D172 after review: fingerprints and notices read whole, short names, the true state of the outlines, the words of
    the node's own states, and Allow again tied to what is picked."""

    def part(self):
        js = read("next.js")
        return js[js.index("// ---- Setup, Advanced: Mapping and graphics, and Other nodes (D172) ----"):js.index("// ---- the back key (D163) ----")]

    def test_fingerprints_are_whole_in_mono_with_their_room_kept(self):
        part, css = self.part(), read("next.css")
        self.assertIn("add.push(actRow({ key: 'ot-print', name: 'It says', line: look ? look.print : '', lineCls: 'nx-fp' }));", part)
        self.assertIn("line: f.self && f.self.fingerprint ? String(f.self.fingerprint) : 'None yet', lineCls: 'nx-fp' }));", part)
        rule = css[css.index("#nxpg-others .nx-row.nx-act .nx-n i.nx-fp {"):]
        rule = rule[:rule.index("}")]
        for want in ("height: auto;", "min-height: 64px;", "var(--nx-mono)", "white-space: normal;", "overflow: visible;", "word-break: normal;",
                     "-webkit-line-clamp: none;"):
            self.assertIn(want, rule)
        # (after the 379 px rule that clamps the page's lines to two, so it wins there too)
        self.assertGreater(css.index("#nxpg-others .nx-row.nx-act .nx-n i.nx-fp {"), css.index("#nxpg-mapping .nx-act:not(.nx-advsel) .nx-n i, #nxpg-others"))
        # the guidance stays while a fingerprint is shown, in the row above it
        self.assertIn("line: look ? 'Type it below as ' + look.name + '\\'s own panel shows it. If they differ, stop: it is not that node'", part)
        # the two fields are told apart
        ot = read("next.html")
        self.assertIn('aria-label="Fingerprint of the node to trust"', ot)
        self.assertIn('aria-label="Fingerprint of the removed node to allow again"', ot)

    def test_each_notice_is_a_row_read_whole(self):
        part, css = self.part(), read("next.css")
        self.assertIn("notes.forEach(function (n, i) { sr.push(actRow({ key: 'ot-note-' + i,", part)
        self.assertNotIn("notes.join(", part)
        self.assertIn("#nxpg-others .nx-row.nx-act .nx-n i.nx-whole {", css)

    def test_names_fit_at_320_and_two_button_rows_stack(self):
        part, css = self.part(), read("next.css")
        for name in ("'Outlines'", "'Controllers'", "'OSC text'", "'Accept devices'", "'Ask the node'", "'Save mapping'", "'Removed node'", "'Allow again'"):
            self.assertIn("name: " + name, part)
            self.assertLessEqual(len(name) - 2, 15, name)
        for gone in ("'Outlines on the display', line", "'Controllers may adjust it'", "'Controllers may push text', line", "'Accept devices from other nodes', line"):
            self.assertNotIn("name: " + gone, part)
        self.assertEqual(part.count("cls: 'nx-stack'"), 3)          # (saved mappings, trusted nodes, a node's removals)
        self.assertIn(".nx .nx-row.nx-stack > .nx-n { flex: 1 1 100%; }", css)

    def test_mapping_off_and_the_node_states_say_what_the_node_says(self):
        part = self.part()
        self.assertIn("var MP_OFF = 'Projection mapping is off on this node. The owner switches it on under Setup.';", part)
        from mctl import fleet
        keys = re.search(r"var OT_LOOK = \{ (\w+): .*?, (\w+): ", part).groups()
        self.assertEqual(keys, ("announcing", "off"))
        self.assertTrue(set(keys) <= set(fleet.STATES))
        # over plain http the trust is not read (403): the page says why, not that it is missing
        self.assertIn("if (r.status === 403 && /secure connection/.test(String(r.data.error || ''))) {", part)

    def test_allow_again_sends_what_is_picked_now(self):
        part = self.part()
        self.assertIn("if (!rmById[T.otAllow]) T.otAllow = removed.length ? String(removed[0].n) : '';", part)
        self.assertIn("if (T.otAllowShown !== null && T.otAllowShown !== T.otAllow) $('nxotallowprint').value = '';", part)
        self.assertIn(".filter(function (r) { return String(r.n) === T.otAllow; })[0];", part)
        self.assertNotIn("pickN", part)
