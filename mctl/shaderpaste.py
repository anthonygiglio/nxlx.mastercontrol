# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Pasted shader code (D183): what kind of code a text is, and the ISF file made of it.

Four kinds. "isf" is a whole ISF file and goes on as it came. "isf-bare" is the code of an ISF shader without its JSON
header (what is copied when only the code is selected): a header with no controls is added. "shadertoy" is the Image tab
of a Shadertoy shader: a header, one #define for each of Shadertoy's names the code uses, and a main() that calls
mainImage() are written around it. Anything else is "unknown".

Nothing is stored and nothing is judged for safety here. The text that comes out goes through Engine.upload() like any
uploaded file, with every check of shaders.parse(), its corrections (D177) and its limits."""
import json
import re
import unicodedata

from . import shaders as S

ISF, BARE, SHADERTOY, UNKNOWN = "isf", "isf-bare", "shadertoy", "unknown"
MAX_FIELD = S.MAX_TEXT                  # Source and Credit, in characters

# The licences a paste may name, by the word the request uses, each with the text written into the file's header.
# shaders.non_commercial() reads that text, so the mark is a property of the file and travels with it.
LICENCES = {
    "mit": "MIT",
    "cc0": "CC0",
    "cc-by": "CC BY",
    "cc-by-nc-sa": "CC BY-NC-SA (non-commercial)",
    "other": "Other, see the code",
    "none": "None stated (Shadertoy default: CC BY-NC-SA 3.0, non-commercial)",
}

# Shadertoy's names, each with what stands for it in ISF. HW_PERFORMANCE is Shadertoy's word for a fast machine: 0.
_NAMES = (("iResolution", "vec3(RENDERSIZE, 1.0)"), ("iTime", "TIME"), ("iGlobalTime", "TIME"), ("iTimeDelta", "TIMEDELTA"),
          ("iFrame", "FRAMEINDEX"), ("iFrameRate", "30.0"), ("iDate", "DATE"), ("iMouse", "vec4(0.0)"),
          ("iSampleRate", "44100.0"), ("HW_PERFORMANCE", "0"))
_NAME_SET = frozenset(n for n, _ in _NAMES)
_DEFINES_NAME = re.compile(r"#[ \t]*(?:define|undef)[ \t]+(%s)\b" % "|".join(n for n, _ in _NAMES if n != "HW_PERFORMANCE"))
_DEFINES_HW = re.compile(r"#[ \t]*define[ \t]+HW_PERFORMANCE\b")

_MAIN_IMAGE = re.compile(r"\bvoid\s+mainImage\s*\(\s*(?:out|inout)\s+(?:(?:highp|mediump|lowp)\s+)?vec4\b[^(){};,]*,"
                         r"\s*(?:const\s+)?(?:in\s+)?(?:(?:highp|mediump|lowp)\s+)?vec2\b[^(){};,]*\)\s*\{")
_COMMENT = re.compile(r"[\s\ufeff]*(?://[^\n]*|/\*(.*?)\*/)", re.S)
_JSON_START = re.compile(r'\s*\{\s*"')
_ISF_NAMES = re.compile(r"\b(?:gl_FragColor|TIME|TIMEDELTA|DATE|FRAMEINDEX|PASSINDEX|RENDERSIZE|isf_FragNormCoord|vv_FragNormCoord"
                        r"|IMG_(?:PIXEL|NORM_PIXEL|THIS_PIXEL|THIS_NORM_PIXEL|SIZE))\b")
_OTHER_TABS = (("mainSound", "Shadertoy's Sound tab"), ("mainCubemap", "Shadertoy's Cube A tab"), ("mainVR", "Shadertoy's VR view"))
# A line that is nothing but the name of a Shadertoy tab, as a comment or bare. Two different ones are several tabs pasted
# as one text; one alone is a heading.
_TAB = re.compile(r"^[ \t/*#=\-\[(<]*([Bb]uffer[ \t]+[A-D]|Common|Image|Sound|Cube[ \t]?A)(?:[ \t]+tab)?[ \t/*#=\-\])>:]*$", re.M)
_CHANNEL = re.compile(r"\biChannel([0-3])\b")
_CHANNEL_INFO = re.compile(r"\b(iChannelResolution|iChannelTime|iChannel\w*|iCh[0-3])\b")
_KEYBOARD = re.compile(r"\bkeyboard\b|\bKEY_[A-Z]", re.I)

# Names that are free on Shadertoy and taken here: ISF's own, the player's, and any #define whose name is one of them in
# another letter case ("#define time iTime"). Every use is renamed, so the shader means what it did.
_TAKEN = frozenset("TIME TIMEDELTA DATE FRAMEINDEX PASSINDEX RENDERSIZE isf_FragNormCoord vv_FragNormCoord IMG_PIXEL IMG_NORM_PIXEL "
                   "IMG_THIS_PIXEL IMG_THIS_NORM_PIXEL IMG_SIZE frame random".split())
_WORDS = re.compile(r"//[^\n]*|/\*.*?\*/|\.?\d[\w.]*|[A-Za-z_]\w*", re.S | re.A)
_DEFINED = re.compile(r"^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)", re.M | re.A)


class PasteError(ValueError):
    """A paste the node does not take; the message says why in plain words. `status` is the HTTP answer: 400 for a
    request that is not right (a missing field, no shader at all), 422 for a shader that is not supported."""

    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def _plain(text):
    return text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")


def _has_header(text):
    """Whether an ISF header stands before the code: a block comment that is a JSON object, or that begins as one ({ and a
    quote), whose fault the upload's check then names. A comment such as /*{ my shader }*/ is only a comment."""
    if _JSON_START.match(text):
        return True                                 # its /* was not copied
    at = 0
    while True:
        m = _COMMENT.match(text, at)
        if m is None:
            return False
        inside, at = m.group(1), m.end()
        if inside is not None and inside.lstrip()[:1] == "{":
            if _JSON_START.match(inside):
                return True
            if len(inside) <= S.MAX_HEADER:
                try:
                    if isinstance(json.loads(inside), dict):
                        return True
                except (ValueError, RecursionError):
                    pass


def _look(text):
    """(kind, why): `why` says in plain words what an "unknown" text is or lacks."""
    if not isinstance(text, str) or not text.strip():
        return UNKNOWN, "paste the shader's code"
    text = _plain(text)
    if text.lstrip()[:1] in ("{", "[") and '"renderpass"' in text:
        return UNKNOWN, "a Shadertoy export file is not supported yet: paste the code of the Image tab"
    if _has_header(text):
        return ISF, ""
    try:
        code = S.strip_comments(text)
    except S.ShaderError as e:
        return UNKNOWN, str(e)
    mains = len(S._MAIN.findall(code))
    if _MAIN_IMAGE.search(code) and not mains:
        return SHADERTOY, ""
    for name, what in _OTHER_TABS:
        if re.search(r"\bvec[24]\s+%s\s*\(|\bvoid\s+%s\s*\(" % (name, name), code):
            return UNKNOWN, "this is %s, which is not supported yet: paste the code of the Image tab" % what
    if mains and re.search(r"\buniform\b", code):
        return UNKNOWN, ("the code declares its own uniforms (GLSL Sandbox code, for example), which is not supported yet: "
                         "paste ISF code, or the Image tab of a Shadertoy shader")
    if mains and _ISF_NAMES.search(code):
        return BARE, ""
    return UNKNOWN, "this is not a shader the node knows: paste ISF code, or the code of the Image tab of a Shadertoy shader"


def classify(text):
    """"isf", "isf-bare", "shadertoy" or "unknown"."""
    return _look(text)[0]


def _fits(text, what="the code"):
    if len(text) > S.MAX_SOURCE or len(text.encode("utf-8", "replace")) > S.MAX_SOURCE:
        raise PasteError("%s is larger than %d KB" % (what, S.MAX_SOURCE // 1024))


def recognise(text):
    """The kind of a pasted text, or PasteError with the reason where it is too large or no shader the node knows."""
    if isinstance(text, str):
        _fits(text)
    kind, why = _look(text)
    if kind == UNKNOWN:
        raise PasteError(why, 400)
    return kind


def _field(value, what):
    """Source or Credit from untrusted input: one line of visible text, or "" when it was left out."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise PasteError("%s must be text" % what, 400)
    value = value.strip()
    if len(value) > MAX_FIELD:
        raise PasteError("%s is longer than %d characters" % (what, MAX_FIELD), 400)
    if any(unicodedata.category(ch) in S.HIDDEN for ch in value):
        raise PasteError("%s holds characters that cannot be seen: type it again" % what, 400)
    return value


def _fields(kind, source, credit, licence):
    """The three checked: Source and Credit as text, and the licence as the text the header gets ("" for none given)."""
    source, credit = _field(source, "Source"), _field(credit, "Credit")
    if source and not S.web_address(source):
        raise PasteError("Source must be a web address that starts with http:// or https://, with no user name (@) in it", 400)
    if licence is None or licence == "":
        licence = "none" if kind == SHADERTOY else ""
    elif not isinstance(licence, str) or licence not in LICENCES:
        raise PasteError("Licence must be one of %s" % ", ".join(LICENCES), 400)
    elif licence == "none" and kind != SHADERTOY:
        licence = ""                            # the default it stands for is Shadertoy's, not ISF code's
    if kind == SHADERTOY:
        if not source:
            raise PasteError("Source is missing: Shadertoy code needs the address of the shader's page", 400)
        if not credit:
            raise PasteError("Credit is missing: Shadertoy code needs the name of its author", 400)
    return source, credit, LICENCES.get(licence, "")


def _header(head):
    """The header comment. */ would end the comment early and //! is refused anywhere in a file, so both are written
    with JSON's \\/, which reads back as the same text."""
    text = json.dumps(head, ensure_ascii=False, separators=(",", ":"))
    return "/*" + text.replace("*/", "*\\/").replace("//!", "/\\/!") + "*/\n"


def _credited(credit, source):
    """Credit and source in one line, for ISF programs that show CREDIT only; the credit alone where both do not fit."""
    both = ", ".join(x for x in (credit, source) if x)
    return both if len(both) <= S.MAX_TEXT else credit


def _new_header(name, credit, source, licence, category=None):
    head = {"ISFVSN": "2", "DESCRIPTION": name, "CREDIT": _credited(credit, source)}
    if category:
        head["CATEGORIES"] = [category]
    head["INPUTS"] = []
    if source:
        head[S.KEY_SOURCE] = source
    if licence:
        head[S.KEY_LICENCE] = licence
    return _header(head)


def _comments(text):
    return "\n".join(w for w in _WORDS.findall(text) if w.startswith(("//", "/*")))


def _marked(licence, text, notes):
    """The licence's words for the header. Where the text's own comments name a non-commercial licence and the words given
    do not, the words say so too, so the mark never depends on the choice made in a menu alone."""
    if S.non_commercial(licence) or not S.non_commercial(_comments(text)):
        return licence
    notes.append("The code's own comments name a non-commercial licence, so it is marked Non-commercial.")
    return "%s (non-commercial, by the code's own comments)" % (licence or "See the code")


def _isf(text, source, credit, licence):
    """An ISF file as it came; with fields given, or a mark to set, its header with those put in. The file's own CREDIT is
    kept. The header is held to the upload's limit before it is read: what is written again is never much larger."""
    plain, notes = _plain(text), []
    try:
        start = S.find_header(plain)
        end = plain.find("*/", start + 2)
        if end < 0 or len(plain[start:end].encode("utf-8", "replace")) > S.MAX_HEADER:
            raise PasteError("the JSON header comment is not closed, or is larger than %d KB" % (S.MAX_HEADER // 1024))
        head = json.loads(plain[start + 2:end], object_pairs_hook=S._no_repeats, parse_constant=S._no_constant)
    except PasteError:
        raise
    except (ValueError, RecursionError):        # ShaderError is a ValueError
        return text, []                         # a header that cannot be read: the upload's check says why
    if not isinstance(head, dict):
        return text, []
    held = S._text(head.get(S.KEY_LICENCE))
    words = _marked(licence or held, plain, notes)
    if not (source or credit) and words == held:
        return text, notes
    if credit:
        if head.get("CREDIT"):
            notes.append("The file names its own credit, which is kept.")
        else:
            head["CREDIT"] = _credited(credit, source)
    if source:
        head[S.KEY_SOURCE] = source
    if words:
        head[S.KEY_LICENCE] = words
    try:
        return plain[:start] + _header(head).rstrip("\n") + plain[end + 2:], notes
    except RecursionError:
        raise PasteError("the JSON header at the top cannot be read")


def _own_name(code):
    """A name of Shadertoy's that the code declares or defines for itself, or None. The tokens are read once: `declares`
    says for each open bracket whether a declaration runs in it, so a name after a comma is a new one only there."""
    m = _DEFINES_NAME.search(code)
    if m:
        return m.group(1)
    toks = [t[0] for t in S._lex(code) if t[3] is None]
    declares = [False]
    for t, after in zip(toks, toks[1:] + [""]):
        if t in S._TYPES and (after[:1].isalpha() or after[:1] == "_"):
            declares[-1] = True
        elif t in "([{":
            declares.append(False)
        elif t in ")]}":
            if len(declares) > 1:
                declares.pop()
            if t == "}":
                declares[-1] = False
        elif t == ";":
            declares[-1] = False
        if after in _NAME_SET and (t in S._TYPES or (t == "," and declares[-1])):
            return after
    return None


def _unsupported(text, code):
    """Raise PasteError for a Shadertoy shader that needs more than its one Image tab; else what is worth a note."""
    tabs = list(dict.fromkeys(" ".join(t.split()).replace("buffer", "Buffer") for t in _TAB.findall(text)))
    if tabs and (len(tabs) > 1 or len(_MAIN_IMAGE.findall(code)) > 1):
        raise PasteError("it holds several Shadertoy tabs (%s), which is not supported yet: only shaders with a single Image tab are"
                         % ", ".join(tabs))
    for name, what in _OTHER_TABS[:2]:
        if re.search(r"\b%s\s*\(" % name, code):
            raise PasteError("it holds %s, which is not supported yet: only shaders with a single Image tab are" % what)
    if len(_MAIN_IMAGE.findall(code)) > 1:
        raise PasteError("it holds more than one mainImage (several tabs), which is not supported yet: only shaders with a single "
                         "Image tab are")
    if re.search(r"\bsamplerCube\b", code):
        raise PasteError("it reads a cubemap, which is not supported yet")
    m = _CHANNEL.search(code)
    if m and _KEYBOARD.search(text):
        raise PasteError("it reads the keyboard (iChannel%s), which is not supported yet" % m.group(1))
    if m:
        raise PasteError("it reads iChannel%s (a picture, video, sound, cubemap or buffer), which is not supported yet" % m.group(1))
    m = _CHANNEL_INFO.search(code)
    if m:
        raise PasteError("it reads %s (about a picture, video, sound or buffer), which is not supported yet" % m.group(1))
    own = None if re.search(r"\buniform\b", code) else _own_name(code)      # a uniform: the upload's check names it
    if own:
        raise PasteError("it makes a name of its own called %s, which is Shadertoy's: rename it in the code" % own)
    if tabs and tabs[0].startswith("Buffer"):
        return ["A line of the code says %s: it was taken as a shader with a single Image tab." % tabs[0]]
    return []


def _rename(text, code):
    """(text, [renamed names]): the names of _TAKEN's kind exchanged for free ones, comments left as they are."""
    words = {w for w in _WORDS.findall(code) if w[0].isalpha() or w[0] == "_"}
    defined = set(_DEFINED.findall(code))
    names = {}
    for w in sorted(words):
        taken = w in _TAKEN or S._OWN.fullmatch(w)
        if not taken and w in defined:
            taken = w.lower() in S._PLAYER_WORDS or (w.lower() in S.RESERVED_LOWER and w not in S.RESERVED)
        if taken and w != "main":
            new = "st_" + w.strip("_")
            while new in words or new in names.values():
                new += "x"
            names[w] = new
    return _WORDS.sub(lambda m: names.get(m.group(0), m.group(0)), text) if names else text, sorted(names)


def _shadertoy(text, name, source, credit, licence):
    text = _plain(text)
    code = S.strip_comments(text)
    said = _unsupported(text, code)
    notes = ["Shadertoy code, converted to ISF."] + said
    default = licence == LICENCES["none"]
    licence = _marked(licence, text, notes)
    text, renamed = _rename(text, code)
    own_hw = _DEFINES_HW.search(code)           # the shader sets it for itself: it is not set again
    used = [(n, v) for n, v in _NAMES if re.search(r"\b%s\b" % n, code) and not (own_hw and n == "HW_PERFORMANCE")]
    # nxlx_color starts at 0, so a colour that the shader never sets is black, not whatever was there, and is not a
    # name a macro of the shader is likely to have. Alpha is 1: the node multiplies the colour by alpha, and Shadertoy code often
    # leaves it at 0.
    out = (_new_header(name, credit, source, licence, "Shadertoy") + "".join("#define %s %s\n" % x for x in used)
           + text.replace("//!", "// !").rstrip() + "\n\n"
           "void main() {\n    vec4 nxlx_color = vec4(0.0);\n    mainImage(nxlx_color, gl_FragCoord.xy);\n"
           "    gl_FragColor = vec4(nxlx_color.rgb, 1.0);\n}\n")
    if any(n == "iMouse" for n, _ in used):
        notes.append("The mouse is not supported yet: iMouse stays at 0.")
    if renamed:
        notes.append("Renamed, since the node uses the name itself: %s." % ", ".join(renamed))
    if default:
        notes.append("No licence stated: Shadertoy's default is non-commercial (CC BY-NC-SA 3.0).")
    return out, notes


def convert(text, kind, name, source=None, credit=None, licence=None, notes=None):
    """The ISF text for a paste of `kind` (see recognise), or PasteError. `name` becomes the DESCRIPTION where the header is
    new. Plain sentences about what was done are added to the list `notes`, when one is given."""
    if kind not in (ISF, BARE, SHADERTOY):
        raise PasteError("this is not a shader the node knows", 400)
    source, credit, licence = _fields(kind, source, credit, licence)
    _fits(text)
    name = S._text(name)
    try:
        if kind == ISF:
            out, said = _isf(text, source, credit, licence)
        elif kind == BARE:
            said = ["No ISF header in the code: one with no controls was added. If the shader has controls, copy the whole file, "
                    "header included."]
            plain = _plain(text)
            out = _new_header(name, credit, source, _marked(licence, plain, said)) + plain.replace("//!", "// !")
        else:
            out, said = _shadertoy(text, name, source, credit, licence)
    except S.ShaderError as e:
        raise PasteError(str(e))
    _fits(out, "the finished file, its header included,")
    if notes is not None:
        notes.extend(said)
    return out
