# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Pasted shader code (D183, mctl/shaderpaste.py): what kind a text is, the ISF made of it, what is refused and why, and
the action `paste` of POST /api/shaders. Every sample was written for this test; none is from a shader site. What the
converted samples draw is judged in tests/test_native_shaders.py (the New renderer) and tests/test_shaders_gpu.py (mpv)."""
import json
import os
import time
import tracemalloc
import unittest
from unittest import mock

from mctl import shaderpaste as P, shaders as S
from mctl.api import ApiError
from mctl.modules import Registry
from mctl.settings import Settings
from tests.test_server import ServerBase
from tests.test_shaders import GOOD, Base

URL, WHO = "https://www.shadertoy.com/view/abc123", "Ana Example"
BARE = "void main() {\n    gl_FragColor = vec4(isf_FragNormCoord, 0.25, 1.0);\n}\n"
# place as colour, and an alpha of 0, which Shadertoy ignores
PLACE = "void mainImage( out vec4 fragColor, in vec2 fragCoord )\n{\n    fragColor = vec4(fragCoord / iResolution.xy, 0.25, 0.0);\n}\n"
# every name that is mapped, names the node uses itself, a //! in a comment, and a comment without a line break at the end
FULL = """// Bands, a sample for the tests //! keep this line
#define TIME iTime
#define time (TIME * 0.5)
#if HW_PERFORMANCE == 0
#define STEPS 4
#else
#define STEPS 8
#endif
float random(vec2 p) { return fract(sin(dot(p, vec2(12.9, 78.2))) * 1e4); }
void mainImage(out vec4 O, vec2 U)
{
    vec2 uv = U / iResolution.xy;
    float frame = float(iFrame) * iTimeDelta + iFrameRate * 0.0 + iSampleRate * 0.0;
    vec3 c = vec3(0.2);
    for (int i = 0; i < STEPS; i++) c += 0.1 * sin(vec3(1.0, 2.0, 3.0) * uv.x * float(i) + time + iGlobalTime * 0.0);
    if (iMouse.z > 0.0) c = c.zyx;
    c += 0.01 * random(uv) + 0.0 * frame + 0.0 * iDate.w;
    O = vec4(c, 1.0);
}
// the end"""


def toy(line="", before=""):
    """A Shadertoy shader with `line` in its mainImage and `before` ahead of it."""
    return "%s\nvoid mainImage(out vec4 o, in vec2 p) {\n    o = vec4(p / iResolution.xy, 0.0, 1.0);\n    %s\n}\n" % (before, line)


def made(text, **kw):
    kind = P.classify(text)
    if kind == P.SHADERTOY:
        kw = dict({"source": URL, "credit": WHO}, **kw)
    return P.convert(text, kind, kw.pop("name", "Sample"), **kw)


class ClassifyTest(unittest.TestCase):
    def test_each_kind(self):
        for text, kind in (
                (GOOD, "isf"), ("// by Ana\n" + GOOD, "isf"), ("/*{ my shader }*/\n" + PLACE, "shadertoy"), ("\ufeff" + GOOD.replace("\n", "\r\n"), "isf"),
                ("/*{ \"ISFVSN\": \"2\", broken }*/ void main() {}", "isf"),                  # the upload says what is wrong
                ("{ \"ISFVSN\": \"2\", \"INPUTS\": [] }*/\n" + BARE, "isf"),                   # its /* was not copied
                (BARE, "isf-bare"), ("void main(void) { gl_FragColor = vec4(fract(TIME)); }", "isf-bare"),
                ("// \"INPUTS\": none, \"ISFVSN\": \"2\"\n" + PLACE, "shadertoy"), ("/* {\"INPUTS\": [1,] */\n" + PLACE, "isf"),
                ("void mainImage(out vec4, vec2) { }", "shadertoy"), ("void mainImage(out vec4 O,vec2 U){O=U.xyxy;}", "shadertoy"),
                ("void mainImage(inout vec4 c, in highp vec2 p) { }", "shadertoy"),
                (PLACE, "shadertoy"), (FULL, "shadertoy"), (PLACE.replace("\n", "\r\n"), "shadertoy"),
                ("void mainImage(\n  out highp vec4 c,\n  const in vec2 p) { c = vec4(1.0); }", "shadertoy"),
                (PLACE + "void main() { mainImage(gl_FragColor, gl_FragCoord.xy); }", "isf-bare"),      # already ported to ISF
                ("// void mainImage(out vec4 a, in vec2 b) {\n" + BARE, "isf-bare"),
                ("", "unknown"), ("   \n", "unknown"), (None, "unknown"), (5, "unknown"), ("hello", "unknown"),
                ("void main() { }", "unknown"), ("/* never closed\n" + BARE, "unknown"),
                ("float mainImage(vec2 p) { return p.x; }", "unknown"),
                ("uniform float time;\nuniform vec2 resolution;\n" + BARE, "unknown"),
                ("vec2 mainSound(int s, float t) { return vec2(0.0); }", "unknown"),
                ("{\"ver\": \"0.1\", \"renderpass\": [{\"code\": \"void mainImage(out vec4 a, in vec2 b) {}\"}]}", "unknown")):
            self.assertEqual(P.classify(text), kind, repr(text)[:80])

    def test_an_unknown_text_is_refused_with_its_reason(self):
        for text, word in (("", "paste the shader"), ("hello", "not a shader the node knows"), ("/* open\n" + BARE, "never closed"),
                           ("uniform float time;\n" + BARE, "GLSL Sandbox"), ("{\"renderpass\": []}", "export file"),
                           ("vec2 mainSound(int s, float t) { return vec2(0.0); }", "Sound tab"),
                           ("void mainCubemap(out vec4 c, in vec2 p, in vec3 o, in vec3 d) { }", "Cube A tab")):
            with self.assertRaises(P.PasteError) as c:
                P.recognise(text)
            self.assertIn(word, str(c.exception))
            self.assertEqual(c.exception.status, 400)

    def test_hostile_texts_take_no_long_time(self):
        n = 60000
        for text in ("void mainImage(out vec4" + "," * n, "void mainImage(out vec4" + ",vec2" * 12800, "void " * (n // 5), "void mainImage(" + " " * n,
                     "/*" * (n // 2), " " * n + "x", "#define " * (n // 8), "// " + "=" * n, "/**/" * (n // 4), "/*{}" * (n // 4),
                     "void mainImage(out vec4 a," + "vec2 " * (n // 5)):
            t = time.monotonic()
            P.classify(text)
            self.assertLess(time.monotonic() - t, 1.0, text[:20])
            with self.assertRaises(P.PasteError) as c:          # too large: refused before it is looked at
                P.recognise(text)
            self.assertEqual(c.exception.status, 422)

    def test_hostile_shadertoy_code_takes_no_long_time_either(self):
        n = 30000
        for more in ("//" + "=" * n, ("//" + "=-" * 150 + "Buffer\n") * (n // 310), ("float" + " " * 300 + "\n") * (n // 306), "1." * (n // 2),
                     ("#define" + " " * 300 + "\n") * (n // 308), "frame " * (n // 6), "float a=(" * (n // 9), "float a," * (n // 8),
                     "float " + ",".join("mctl_%d" % i for i in range(n // 10)) + ";", "random " * 2000 + " ".join("st_random" + "x" * i for i in range(150)),
                     "// non-" * (n // 7), "/* by nc" + " " * n + "*/", "([{" * (n // 3), ")]}" * (n // 3)):
            text = PLACE + more
            self.assertLessEqual(len(text), S.MAX_SOURCE)
            t = time.monotonic()
            self.assertEqual(P.recognise(text), "shadertoy")
            try:
                self.assertLessEqual(len(P.convert(text, "shadertoy", "x", URL, WHO).encode()), S.MAX_SOURCE)
            except P.PasteError:
                pass
            self.assertLess(time.monotonic() - t, 2.0, more[:20])

    def test_a_deeply_nested_header_is_refused_at_once(self):
        code = "*/ void main(){gl_FragColor=vec4(1.);}"
        tracemalloc.start()
        self.addCleanup(tracemalloc.stop)
        for depth in (15900, 4000, 400):
            text = "/*{\"A\":" + "[" * depth + "]" * depth + "}" + code
            t = time.monotonic()
            self.assertEqual(P.recognise(text), "isf")
            try:
                out = P.convert(text, "isf", "x", None, "me")
                self.assertLess(len(out), len(text) + 100)
            except P.PasteError as e:
                self.assertEqual(e.status, 422)
                self.assertEqual("larger than 8 KB" in str(e), depth == 15900, str(e))
            else:
                self.assertNotEqual(depth, 15900)
            self.assertLess(time.monotonic() - t, 1.0)
        self.assertLess(tracemalloc.get_traced_memory()[1], 20e6)


class ConvertTest(unittest.TestCase):
    def test_an_isf_file_goes_on_as_it_came(self):
        for text in (GOOD, "\ufeff" + GOOD.replace("\n", "\r\n")):
            self.assertEqual(made(text), text)

    def test_fields_given_with_an_isf_file_go_into_its_header(self):
        notes = []
        out = S.parse(made(GOOD, source=URL, credit=WHO, licence="mit", notes=notes))
        self.assertEqual((out["credit"], out["source_url"], out["licence_text"], out["licence"]), (WHO + ", " + URL, URL, "MIT", ""))
        self.assertEqual((out["description"], [i["name"] for i in out["inputs"]], notes), ("mine", ["k"], []))
        self.assertEqual(out["code"], S.parse(GOOD)["code"])
        own = GOOD.replace("{\"DESCRIPTION\"", "{\"CREDIT\": \"by Bo\", \"DESCRIPTION\"")
        out = S.parse(made(own, credit=WHO, licence="cc-by-nc-sa", notes=notes))
        self.assertEqual((out["credit"], out["licence"], len(notes)), ("by Bo", "non-commercial", 1))    # the author's own credit stays
        self.assertEqual(S.parse(made(GOOD, licence="none"))["licence"], "")                 # Shadertoy's default is not ISF code's
        broken = "/*{ \"ISFVSN\": \"2\", }*/\n" + BARE
        self.assertEqual(made(broken, credit=WHO), broken)                                   # the upload's check says what is wrong

    def test_a_header_near_the_limit_takes_a_credit(self):
        inputs = [{"NAME": "in%d" % i, "TYPE": "float", "LABEL": "L" * 60, "DEFAULT": 0.5, "MIN": 0.0, "MAX": 1.0} for i in range(S.MAX_INPUTS)]
        head = json.dumps({"ISFVSN": "2", "DESCRIPTION": "x", "INPUTS": inputs}, indent=4)
        text = "/*" + head + " " * (S.MAX_HEADER - len(head) - 2) + "*/\n" + BARE
        self.assertEqual(len(S.parse(text)["inputs"]), S.MAX_INPUTS)
        out = S.parse(made(text, credit="c" * 150, source=URL, licence="mit"))
        self.assertEqual((len(out["inputs"]), out["credit"][:150], out["source_url"]), (S.MAX_INPUTS, "c" * 150, URL))

    def test_bare_code_gets_a_header(self):
        notes = []
        out = S.parse(made(BARE, name="Glow", notes=notes))
        self.assertEqual((out["description"], out["credit"], out["inputs"], out["licence"]), ("Glow", "", [], ""))
        self.assertIn("header", notes[0])
        self.assertEqual(S.parse(made(BARE, credit=WHO))["credit"], WHO)

    def test_shadertoy_code_passes_the_nodes_own_check(self):
        for text in (PLACE, FULL, FULL.replace("\n", "\r\n"), toy()):
            parsed = S.parse(made(text))
            S.translate(parsed, (1280, 720))
            S.translate_native(parsed, (1280, 720))
            self.assertEqual((parsed["description"], parsed["credit"], parsed["source_url"], parsed["categories"], parsed["inputs"]),
                             ("Sample", WHO + ", " + URL, URL, ["Shadertoy"], []))

    def test_what_is_written_around_shadertoy_code(self):
        notes = []
        out = made(PLACE, notes=notes)
        self.assertIn("#define iResolution vec3(RENDERSIZE, 1.0)\n" + PLACE, out)
        self.assertEqual(out.count("#define"), 1)                        # only the names the code uses
        self.assertTrue(out.endswith("    gl_FragColor = vec4(nxlx_color.rgb, 1.0);\n}\n"))
        self.assertEqual(notes, ["Shadertoy code, converted to ISF.",
                                 "No licence stated: Shadertoy's default is non-commercial (CC BY-NC-SA 3.0)."])
        notes = []
        out = made(FULL, notes=notes, licence="mit")
        for name, value in P._NAMES:
            self.assertIn("#define %s %s\n" % (name, value), out)
        self.assertIn("// Bands, a sample for the tests // ! keep this line", out)              # the author's comments stay
        self.assertIn("#define st_TIME iTime\n#define st_time (st_TIME * 0.5)\n", out)
        self.assertIn("float st_random(vec2 p)", out)
        self.assertIn("// the end\n\nvoid main() {", out)
        self.assertEqual(notes[1:], ["The mouse is not supported yet: iMouse stays at 0.",
                                     "Renamed, since the node uses the name itself: TIME, frame, random, time."])

    def test_a_new_name_is_never_one_the_code_has(self):
        out = made(toy("float st_random = 0.0, st_randomx = 0.0, random = 1.0; o.x += random;"))
        self.assertIn("st_randomxx = 1.0; o.x += st_randomxx;", out)

    def test_a_taken_word_in_a_comment_stays(self):
        out = made(toy("o.x = random; /* random frame */", "// random and TIME\nfloat random = 1.0;"))
        self.assertIn("// random and TIME\nfloat st_random = 1.0;", out)
        self.assertIn("o.x = st_random; /* random frame */", out)

    def test_a_name_of_shadertoys_declared_again_is_refused(self):
        for before in ("float a, iTime;", "bool iMouse;", "vec2 a = vec2(1.0, 2.0), iResolution;", "float f(float iTime) { return iTime; }",
                       "float f(vec2 a, float iTime) { return a.x; }", "#define iTime 3.0", "#undef iTime", "const vec3 iResolution = vec3(1.0);"):
            with self.assertRaises(P.PasteError, msg=before) as c:
                made(toy("", before))
            self.assertIn("rename it", str(c.exception))
        for before in ("float f(vec2 a, float t) { return t; }\nfloat g() { float a = f(vec2(1.0), iTime), b = iTime; return a + b; }",
                       "float g() { float a = 1.0; return max(a, iTime); }", "vec2 g() { return vec2(1.0, iTime); }"):
            S.parse(made(toy("", before)))

    def test_a_shader_may_set_hw_performance_itself(self):
        for before in ("#ifndef HW_PERFORMANCE\n#define HW_PERFORMANCE 1\n#endif", "#define HW_PERFORMANCE 1"):
            out = made(toy("o.x = float(HW_PERFORMANCE);", before))
            self.assertEqual(out.count("#define HW_PERFORMANCE"), 1)
            S.parse(out)

    def test_a_global_set_from_the_time_is_still_corrected(self):
        fixed, said = S.correct(made(toy("o.x = t;", "float t = iTime;")))
        self.assertEqual(len(said), 1)
        self.assertIn("void main() { t = iTime;", fixed)
        S.parse(fixed)

    def test_text_in_the_fields_cannot_leave_the_header(self):
        who = "A */ void main() {} /* //! \" \\ é"
        head = S.parse(made(PLACE, credit=who, name="x */ y"))
        self.assertEqual((head["credit"], head["description"]), (who + ", " + URL, "x */ y"))
        source = "https://a.example/*/x//!HOOK"
        out = made(PLACE, source=source)
        self.assertNotIn("//!", out)
        self.assertEqual(S.parse(out)["source_url"], source)
        long = "n" * 190
        self.assertEqual(S.parse(made(PLACE, credit=long))["credit"], long)         # no half an address in the credit

    def test_what_is_not_supported_yet_is_said_by_name(self):
        for text, word in (
                (toy("o = texture(iChannel0, p);"), "iChannel0"), (toy("o = texelFetch(iChannel3, ivec2(0), 0);"), "iChannel3"),
                (toy("o = texture(T, p);", "#define T iChannel0"), "iChannel0"), (toy("o = texture(\n iChannel1\n , p);"), "iChannel1"),
                (toy("o = textureLod(iChannel2, p, 0.0);"), "iChannel2"),
                (toy("o.xy /= iChannelResolution[0].xy;"), "iChannelResolution"), (toy("o.x = iChannelTime[1];"), "iChannelTime"),
                (toy("o = texelFetch(iChannel1, ivec2(KEY_LEFT, 0), 0);", "const int KEY_LEFT = 37;"), "keyboard (iChannel1)"),
                (toy("", "vec3 f(samplerCube s) { return vec3(0.0); }"), "cubemap"),
                (toy("", "vec2 mainSound(int s, float t) { return vec2(0.0); }"), "Sound tab"),
                (toy("", "void mainCubemap(out vec4 c, in vec2 p, in vec3 o, in vec3 d) { }"), "Cube A tab"),
                ("// Buffer A\n" + toy() + "// Image\n", "(Buffer A, Image)"), ("Buffer  B\n" + toy() + toy(), "(Buffer B)"),
                ("// ---- Common ----\nfloat f() { return 1.0; }\n/* === buffer D tab === */\n" + toy(), "(Common, Buffer D)"),
                ("// Common\n// Image\n" + toy(), "(Common, Image)"), (toy() + toy(), "more than one mainImage")):
            self.assertEqual(P.classify(text), "shadertoy")
            with self.assertRaises(P.PasteError, msg=word) as c:
                made(text)
            self.assertIn(word, str(c.exception))
            self.assertIn("not supported yet", str(c.exception))
            self.assertEqual(c.exception.status, 422)
        for text in ("// Common\n" + toy(), "// Image\n" + toy(), "// Common\n// Common\n" + toy()):
            notes = []
            S.parse(made(text, notes=notes))
            self.assertEqual(len(notes), 2, notes)
        notes = []
        S.parse(made("// Buffer A\n" + toy(), notes=notes))
        self.assertIn("Buffer A", notes[1])
        for text in ("// reads nothing from iChannel0\n" + toy(), "// Common functions of this shader\n" + toy(), "// see Buffer A of the other one\n" + toy()):
            S.parse(made(text))                                          # a word in a comment is only a word

    def test_source_and_credit(self):
        for kw, word in (({"source": None}, "Source"), ({"credit": None}, "Credit"), ({"source": "  "}, "Source"), ({"credit": ""}, "Credit"),
                         ({"credit": 5}, "Credit"), ({"source": "shadertoy.com/view/x"}, "Source"), ({"source": "javascript:alert(1)"}, "Source"),
                         ({"source": "https://a b"}, "Source"), ({"source": "https://shadertoy.com@evil.example/x"}, "Source"),
                         ({"source": "https://a.example/\u202egpj"}, "Source"), ({"source": "https://a.example/" + "x" * 200}, "Source"),
                         ({"credit": "x" * 201}, "Credit"), ({"credit": "a\u202eb"}, "Credit"), ({"credit": "a\nb"}, "Credit"),
                         ({"licence": "free"}, "Licence"), ({"licence": ["mit"]}, "Licence")):
            with self.assertRaises(P.PasteError, msg=str(kw)) as c:
                made(PLACE, **kw)
            self.assertTrue(str(c.exception).startswith(word), str(c.exception))
            self.assertEqual(c.exception.status, 400)

    def test_the_licence_mark(self):
        marked = {k: S.parse(made(PLACE, licence=k))["licence"] for k in P.LICENCES}
        self.assertEqual(marked, {"mit": "", "cc0": "", "cc-by": "", "cc-by-nc-sa": "non-commercial", "other": "", "none": "non-commercial"})
        self.assertEqual(S.parse(made(PLACE))["licence"], "non-commercial")                   # none given: Shadertoy's default

    def test_the_codes_own_comments_set_the_mark_whatever_was_chosen(self):
        for words in ("Attribution-NonCommercial", "CC BY-NC-SA 3.0", "cc by nc", "non-commercial use", "Not for commercial use!"):
            for licence in ("mit", "cc0", "cc-by", "other"):
                notes = []
                out = S.parse(made("// " + words + "\n" + PLACE, licence=licence, notes=notes))
                self.assertEqual(out["licence"], "non-commercial", (words, licence))
                self.assertTrue(out["licence_text"].startswith(P.LICENCES[licence]), out["licence_text"])
                self.assertIn("own comments", notes[1])
        notes = []
        for licence in ("cc-by-nc-sa", None):
            made("// non-commercial\n" + PLACE, licence=licence, notes=notes)
        self.assertNotIn("own comments", " ".join(notes))               # marked by the choice already
        for text in (BARE, GOOD):
            notes = []
            out = made("// by Ana, CC BY-NC-SA\n" + text, notes=notes)
            self.assertEqual((S.parse(out)["licence"], "own comments" in notes[-1]), ("non-commercial", True))
            self.assertEqual(made(out), out)                            # pasted again, it is marked already and stays as it is
        for words in ("free for commercial use", "nc = noise count", "advanced commerce"):
            self.assertEqual(S.parse(made("// " + words + "\n" + PLACE, licence="mit"))["licence"], "", words)
        self.assertEqual(S.parse(made(toy("o.x = by-nc;", "float by = 1.0, nc = 2.0;"), licence="mit"))["licence"], "")     # code, not a comment

    def test_a_link_in_a_header_is_a_web_address_or_nothing(self):
        for v in ("javascript:alert(1)", "https://a\"b", 5, None, "http://", "https://a.example/" + "x" * 200,
                  "https://a.example/\u202egpj.exe", "https://a.example/\x00", "https://a.example/\x1b[31m", "https://a.example/\u200b",
                  "https://user:pw@a.example/", "https://a.example@b.example", "https://a.example/x\n"):
            text = "/*" + json.dumps({"NXLX_SOURCE": v, "NXLX_LICENSE": v}) + "*/\n" + BARE
            self.assertEqual(S.parse(text)["source_url"], "", v)
        for v in ("https://a.example/@ana/x?q=a@b#c", "http://a.example"):
            self.assertEqual(S.web_address(v), v)


class PasteRouteTest(Base):
    def paste(self, **kw):
        return self.engine.api_set(dict({"action": "paste", "name": "Pasted"}, **kw), None, "t")

    def refused(self, status, **kw):
        with self.assertRaises(ApiError) as c:
            self.paste(**kw)
        self.assertEqual(c.exception.status, status, c.exception.message)
        return c.exception.message

    def row(self, sid="Pasted.fs"):
        return next(s for s in self.engine.library() if s["id"] == sid)

    def test_an_isf_paste_is_an_upload(self):
        r = self.paste(code=GOOD)
        self.assertEqual(r["pasted"], {"kind": "isf", "converted": False, "notes": []})
        self.assertEqual(r["uploaded"], {"name": "Pasted.fs", "size": len(GOOD.encode()), "accepted": True, "corrected": [], "controls": 1,
                                         "gpu": "first play"})
        with open(os.path.join(self.tmp, "shaders", "Pasted.fs")) as f:
            self.assertEqual(f.read(), GOOD)
        self.assertTrue(self.engine.show("Pasted.fs", {"k": 2})["ok"])
        self.assertNotIn("pasted", self.engine.api_set({"action": "upload", "name": "file.fs", "source": GOOD}, None, "t"))
        self.assertEqual(self.paste(code=BARE, name="Bare.fs")["pasted"]["kind"], "isf-bare")
        self.assertIn("Bare.fs", [s["id"] for s in self.engine.library()])

    def test_a_shadertoy_paste_plays_and_is_marked_also_after_a_restart(self):
        r = self.paste(code=FULL, source=URL, credit=WHO)
        self.assertEqual((r["pasted"]["kind"], r["pasted"]["converted"], r["uploaded"]["accepted"]), ("shadertoy", True, True))
        want = ("non-commercial", P.LICENCES["none"], URL, WHO + ", " + URL)
        for rows in (r["shaders"], self.engine.state()["shaders"]):
            row = next(s for s in rows if s["id"] == "Pasted.fs")
            self.assertEqual((row["licence"], row["licence_text"], row["source_url"], row["credit"]), want)
        self.assertEqual({s["licence"] for s in self.engine.library() if s["source"] == "bundled"}, {""})
        self.assertTrue(self.engine.show("Pasted.fs")["ok"])
        # a new engine on the same folder with nothing remembered, as after a restart of the panel
        again = Settings(self.settings.path)
        again.load()
        fresh = type(self.engine)(self.api, thread=False)
        self.assertEqual(fresh._cache, {})
        with mock.patch.object(self.api, "settings", again), mock.patch.object(self.api, "registry", Registry(again, "x86")):
            row = next(s for s in fresh.library() if s["id"] == "Pasted.fs")
        self.assertEqual((row["licence"], row["licence_text"], row["source_url"], row["credit"]), want)

    def test_refusals_store_nothing(self):
        self.assertIn("Source", self.refused(400, code=PLACE, credit=WHO))
        self.assertIn("Credit", self.refused(400, code=PLACE, source=URL))
        self.assertIn("not a shader", self.refused(400, code="hello"))
        self.assertIn("paste the shader", self.refused(400))
        self.assertIn("iChannel0", self.refused(422, code=toy("o = texture(iChannel0, p);"), source=URL, credit=WHO))
        for name in (None, "", 5, "../x", "a/b", ".x", "x" * 80, "é"):
            self.assertIn("Name", self.refused(400, name=name, code=GOOD))
        self.refused(409, name="nxlx-aurora", code=GOOD)
        self.refused(400, code=GOOD, replace="yes")
        # the upload's own checks, on what the paste became
        self.assertIn("\\", self.refused(422, code=toy("", "#define A 1.0 + \\\n 2.0"), source=URL, credit=WHO))
        self.assertIn("#extension", self.refused(422, code="#extension X : enable\n" + PLACE, source=URL, credit=WHO))
        self.assertIn("generator", self.refused(422, code="void main() { gl_FragColor = IMG_THIS_PIXEL(inputImage); }"))
        self.assertIn("uniform", self.refused(422, code="uniform vec3 iResolution;\n" + PLACE, source=URL, credit=WHO))
        self.assertIn("plain text", self.refused(422, code="// \ud800\n" + PLACE, source=URL, credit=WHO))
        self.assertIn("plain text", self.refused(422, code=GOOD + "// \ud800\n"))
        folder = os.path.join(self.tmp, "shaders")
        self.assertEqual(os.listdir(folder) if os.path.isdir(folder) else [], [])

    def test_the_uploads_limits_hold(self):
        pad = "// " + "x" * (S.MAX_SOURCE - 200) + "\n"
        self.assertIn("32 KB", self.refused(422, code=GOOD + " " * S.MAX_SOURCE))
        self.assertIn("32 KB", self.refused(422, code=pad + PLACE, source=URL, credit=WHO))      # it fits, but not with its header
        self.paste(code=GOOD)
        self.assertIn("already exists", self.refused(409, code=GOOD))
        self.assertEqual(self.paste(code=PLACE, source=URL, credit=WHO, replace=True)["pasted"]["kind"], "shadertoy")
        self.assertEqual(self.row()["licence"], "non-commercial")
        for i in range(S.MAX_UPLOADS - 1):
            self.engine.upload("s%d.fs" % i, GOOD)
        self.assertIn("at most", self.refused(409, name="one more", code=GOOD))

    def test_a_correction_and_a_picture_are_as_for_an_upload(self):
        class Thumbs:
            shaders, beside_play, asked = True, False, []

            def upload(self, path, beside=True):
                self.asked.append((os.path.basename(path), beside))
                return "making"

            def token(self, path):
                return None

            def gave_up(self, path):
                return False
        with mock.patch.object(self.api, "thumbs", Thumbs()):
            r = self.paste(code=toy("o.x = t;", "float t = iTime;"), source=URL, credit=WHO)
        self.assertEqual((len(r["uploaded"]["corrected"]), r["uploaded"]["thumb"], Thumbs.asked), (1, "making", [("Pasted.fs", True)]))


class PasteRolesTest(Base, ServerBase):
    def test_who_may_paste(self):
        """The same as an upload: an Operator (`live`) and an Owner; not a Guest, a controller or nobody."""
        from mctl import osc
        full, _ = self.pair()
        view = self.call("POST", "/api/devices/invite", {"name": "g", "role": "view"}, token=full)[1]["token"]
        live = self.call("POST", "/api/devices/invite", {"name": "o", "role": "live"}, token=full)[1]["token"]
        body = {"action": "paste", "name": "p", "code": PLACE, "source": URL, "credit": WHO}
        self.assertEqual(self.call("POST", "/api/shaders", body)[0], 401)
        self.assertEqual(self.call("POST", "/api/shaders", body, token=view)[0], 403)
        self.assertEqual(self.call("POST", "/api/shaders", body, token=full, csrf=False)[0], 403)
        self.assertEqual(self.api.handle("POST", "/api/shaders", body, osc.OSC_DEVICE, "10.0.0.5")[0], 403)
        st, r, _ = self.call("POST", "/api/shaders", body, token=live)
        self.assertEqual((st, r["pasted"]["kind"], r["uploaded"]["name"]), (200, "shadertoy", "p.fs"))
        self.assertEqual(self.call("POST", "/api/shaders", dict(body, name="q"), token=full)[0], 200)
        st, r, _ = self.call("GET", "/api/shaders", token=view)
        self.assertEqual([s["licence"] for s in r["shaders"] if s["source"] == "uploaded"], ["non-commercial"] * 2)
        st, r, _ = self.call("POST", "/api/shaders", dict(body, name="r", credit=""), token=full)
        self.assertEqual((st, "Credit" in r["error"]), (400, True))
        self.api.registry.set_enabled("shaders", False)
        self.assertEqual(self.call("POST", "/api/shaders", dict(body, name="s"), token=full)[0], 409)


if __name__ == "__main__":
    unittest.main()
