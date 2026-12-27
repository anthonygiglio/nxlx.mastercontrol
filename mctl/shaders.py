# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Shader sources: ISF generator shaders drawn by the player's GPU in place of a clip.

An ISF file (Interactive Shader Format) is a GLSL fragment shader with a JSON comment at the top that names its
inputs. Here a generator (a shader that needs no picture) is translated into an mpv user shader and drawn over a
"carrier": a tiny black picture that the player makes itself, 30 times a second, so that there are frames to draw on.

How it sits in the player (all of it checked against a real mpv in CI, see tests/test_shaders_gpu.py):
* the shader hooks NATIVE, the first stage, and the carrier is RGB, so everything mpv does afterwards still applies:
  the brightness that the panel's opacity, fades and Blackout use (a shader at the MAIN stage ignored it), scaling,
  and the projection mapping, which stays where it was at the OUTPUT stage;
* the shader's own size is set with WIDTH and HEIGHT, so the carrier can stay tiny whatever the drawing size;
* TIME is counted from mpv's `frame` number and the carrier's frame rate (see SHADERS.md for how exact that is). It is
  put together in high precision from small whole numbers: with Mesa's software GPU on OpenGL ES in CI, a shader
  that computed mod(float(frame), 1048576.0) drew a black picture with no error (most likely medium precision);
* input values are written into the shader as constants, like the mapper's numbers: nothing but checked numbers and
  the shader's own code reach the GPU. The code itself is untrusted text from a full-access device; it is bounded in
  size, may not carry mpv's own `//!` commands or preprocessor includes, and what the GPU refuses is taken off again.

Sources live in two places: the bundled set in mctl/shaders.d and uploads in <state>/shaders. The generated GLSL goes
to the player's runtime folder under fresh names, as the mapper's does (the player cannot read the state folder).
"""

import hashlib
import json
import math
import os
import re
import socket
import threading
import time
import unicodedata

from . import locks, paths, profile
from .api import ApiError, valid_name
from .player import PlayerError

MAX_SOURCE = 32 * 1024        # bytes of one ISF file (it must also fit a JSON request)
MAX_HEADER = 8 * 1024
# What may stand before the JSON header: blank space and comments (the credit lines of a real file), this much of them.
# Credits run to a few hundred bytes and a whole licence text to one or two KB; with the header's 8 KB this still
# leaves 20 KB of the 32 for the code (both limits are counted once line ends are \n: with Windows line ends the file
# itself is a little larger). No comment that starts after this is looked at when the header is searched for.
MAX_LEADING = 4 * 1024
MAX_INPUTS = 24
MAX_UPLOADS = 64
UPLOAD_TEMP = r"\.upload-\d+-\d+|\..+\.fs\.original\.tmp"     # upload() writes here first: .upload-<process>-<thread>,
# and .<name>.original.tmp for the copy of a corrected file as it came (D177)
MAX_TEXT = 200                # description, credit
CARRIER_FPS = 30
HEIGHTS = (360, 540, 720, 1080)         # every drawing height any board may use (a settings file may hold any of them)
DEFAULT_HEIGHT = 540                    # for a Pi 4 and for a board nobody has measured; see default_height() and profile.py
FRAME_WRAP = 1 << 24                    # the carrier's frame number is carried in three bytes (6.4 days at 30 a second)
SPEED_MIN, SPEED_MAX = 0.0, 4.0         # the speed control: 1 is the shader's own pace, 0 freezes it
GAIN_MIN, GAIN_MAX = 0.0, 2.0           # the brightness trim: 1 leaves the shader as it is
CLOCKS = ("carrier", "frame")
DWELL_MIN, DWELL_MAX, DWELL_DEFAULT = 10, 3600, 180
VERIFY_SECONDS = 4.0
BUNDLED_DIR = os.path.join(os.path.dirname(__file__), "shaders.d")
# Packs: the project's own shaders lie in BUNDLED_DIR itself; each folder inside it is a pack of somebody else's
# shaders under its own licence (see THIRD_PARTY_LICENSES.md). Uploads are listed as the pack "uploads".
PACK_OWN, PACK_UPLOADS = "nxlx", "uploads"
DRIVE_CHECK_CACHE = 1024         # checked drive shaders remembered: more than any list of the library or the media groups (500)
PACK_DRIVE = "media drive"      # the shaders folder of the node's media drive (D152)
PACK = re.compile(r"[a-z0-9][a-z0-9-]{0,31}")
MAX_PACKS = 16
FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.\-]{0,59}\.fs")
INPUT_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,31}")
# The carrier with a clock: each frame's three colour bytes are its own number (red the lowest), so a shader can read
# how many frames the carrier has played, and the panel can read the same number from the player (time-pos).
_COUNTER = "format=gbrp,geq=r=N-256*floor(N/256):g=floor(N/256)-256*floor(N/65536):b=floor(N/65536)-256*floor(N/16777216),"
CARRIER = re.compile(r"av://lavfi:color=c=black:size=[0-9]{1,4}x[0-9]{1,4}:rate=%d,(?:%s)?format=rgb0" % (CARRIER_FPS, re.escape(_COUNTER)))
TYPES = ("float", "bool", "long", "color", "point2D", "event")
# The two kinds of ISF file. A generator draws from nothing and takes the screen (this file and shaderlive.py); a
# filter changes the picture that is playing and is put on over it (effects.py). A filter has exactly one picture
# input, called inputImage as ISF's own convention has it, and reads it with the IMG_ calls below.
GENERATOR, FILTER = "generator", "filter"
IMAGE = "inputImage"
# What stands in when a shader is refused and there is none to go back to: the carrier itself is not black any more
# (its colour is its frame number), so black is drawn over it.
BLACK = "//!HOOK NATIVE\n//!BIND HOOKED\n//!DESC nxlx black\n\nvec4 hook() {\n    return vec4(0.0, 0.0, 0.0, 1.0);\n}\n"
# Names an input may not have: GLSL's own words, what mpv and this translator define, and ISF's built-ins.
RESERVED = frozenset("""
attribute const uniform varying layout centroid flat smooth noperspective patch sample break continue do for while
switch case default if else subroutine in out inout float double int void bool true false invariant precise discard
return mat2 mat3 mat4 vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 uint uvec2 uvec3 uvec4 lowp mediump highp
precision sampler2D sampler3D samplerCube struct common partition active asm class union enum typedef template this
goto inline noinline volatile public static extern external interface long short half fixed unsigned superp input
output filter sizeof cast namespace using main hook frame random input_size target_size tex_offset pixel_size color
texture texture2D radians degrees sin cos tan asin acos atan pow exp log exp2 log2 sqrt inversesqrt abs sign floor
ceil fract mod min max clamp mix step smoothstep length distance dot cross normalize reflect refract
TIME TIMEDELTA DATE FRAMEINDEX PASSINDEX RENDERSIZE isf_FragNormCoord vv_FragNormCoord
mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 sampler2DShadow samplerCubeShadow sampler2DArray
sampler2DArrayShadow isampler2D isampler3D isamplerCube isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray
coherent restrict readonly writeonly resource atomic_uint hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4
sampler3DRect image1D image2D image3D imageCube
IMG_PIXEL IMG_NORM_PIXEL IMG_THIS_PIXEL IMG_THIS_NORM_PIXEL IMG_SIZE
""".split())
RESERVED_LOWER = frozenset(w.lower() for w in RESERVED)
# No nested optional white space: "(\s*(?:void)?\s*)" took seconds on "void main(" followed by 31,000 spaces.
_MAIN = re.compile(r"\bvoid\s+main\s*\(\s*(?:void\s*)?\)")
_DIRECTIVE = re.compile(r"^[ \t]*#[ \t]*(\w*)(?:[ \t]+(\w+))?", re.M)
_ALLOWED_DIRECTIVES = ("define", "undef", "if", "ifdef", "ifndef", "else", "elif", "endif")
_GLOBAL_IO = re.compile(r"\b(?:uniform|varying|attribute|layout)\b|(?:^|[;{}])\s*(?:in|out)\s")
_IMG = re.compile(r"\bIMG_(?:PIXEL|NORM_PIXEL|THIS_PIXEL|THIS_NORM_PIXEL|SIZE)\b")
# The five ways a filter may read the playing picture, each with what it becomes in the player's text (effects.py
# defines those functions). The picture's name is the first argument and is not passed on: no other texture can be
# named. A call that names anything else is left as it is, and what is left is refused.
_IMG_CALLS = ((re.compile(r"\bIMG_THIS_(?:NORM_)?PIXEL(\s*)\((\s*)%s(\s*)\)" % IMAGE), "mctl_img_this()"),
              (re.compile(r"\bIMG_NORM_PIXEL(\s*)\((\s*)%s(\s*)," % IMAGE), "mctl_img_norm("),
              (re.compile(r"\bIMG_PIXEL(\s*)\((\s*)%s(\s*)," % IMAGE), "mctl_img_px("),
              (re.compile(r"\bIMG_SIZE(\s*)\((\s*)%s(\s*)\)" % IMAGE), "mctl_img_size()"))
_HOST_NAMES = re.compile(r"\b_%s_\w*" % IMAGE)
# What mpv defines for a texture a hook binds. An effect's text binds the picture's own planes besides the hooked
# picture (effects.py), so a filter could otherwise read those through the player's names.
# Every texture mpv has a name for at some stage, with every companion it defines for a bound one: a filter that says
# LUMA_gather(...) or PREV_tex(...), or has an input called RGB_size, is refused here with its reason instead of by
# the GPU later. (Only these prefixes: a name such as cell_size or ring_pos is an honest one and stays allowed.)
_PLANES = re.compile(r"\b(?:HOOKED|LUMA|CHROMA|RGB|XYZ|ALPHA|NATIVE|MAINPRESUB|MAIN|LINEAR|SIGMOID|PREKERNEL|POSTKERNEL|SCALED|PREV|OUTPUT)"
                     r"_(?:raw|pos|size|rot|off|pt|map|mul|tex|texOff|gather|lod)\w*")
# mpv's own uniforms that change with every frame. They are not ISF, and a filter that read them would move (or
# flicker) outside TIME, where the flash limit could not see it.
_PLAYER_CLOCK = re.compile(r"\b(?:frame|random)\b")
_CLOCK = re.compile(r"\b(?:TIME|TIMEDELTA|FRAMEINDEX|DATE)\b")
_FLASH = re.compile(r"strob|flash|flicker|blink", re.I)
# Names the player and this translator own, in any letter case: the hook, mpv's textures and their companions.
_OWN = re.compile(r"\b(?:mctl_\w*|hook|hooked\w*|texture\d+|texcoord\d+|texture_(?:size|rot|off)\d+|pixel_size\d+|texmap\d+"
                  r"|out_color|input_size|target_size|tex_offset)\b", re.I)
# Two names that many ISF files use and the player owns. They are not refused: every use is renamed to a mctl_ name
# (which a file cannot write itself), so the player's own `out_color` and `color` are never touched by a file.
_RENAMED = "out_color"                  # in the code, spelled exactly so; any other letter case stays refused
_INPUT_RENAMED = ("color",)             # as an input's name, in any letter case
# The words of RESERVED that are the player's and this translator's own (not GLSL's, not ISF's). As an input's name
# they are refused in any letter case, `color` apart (above). Every other reserved word is the language's or ISF's
# and means something in its exact spelling only: see renamed().
_PLAYER_WORDS = frozenset("main hook frame random input_size target_size tex_offset pixel_size color".split())
# The only texts a bool input's DEFAULT may be, besides true, false and the numbers 0 and 1 (D66).
_BOOL_TEXT = {"0": False, "1": True, "false": False, "true": True}
_BLANK = " \t\n\x0b\x0c"               # what may stand between the comments before the header (line ends are \n by then)


HIDDEN = ("Cc", "Cf", "Zl", "Zp", "Cs")      # Unicode categories no name or label may hold
# A bundled shader with this category is made to be performed with (strong, rhythmic): it is in the library but not in
# the Vibes rotation until someone puts it there. Everything else is in until it is taken out.
PERFORMANCE = "performance"


class ShaderError(ValueError):
    """An ISF file this box will not take; the message says why in plain words."""


# ---- what a board can draw -----------------------------------------------------------------------------------------------
def heights_for(board):
    """The drawing heights offered on a board. Measured on a Pi 4 (2560 x 1440 at 75 Hz): at 1080 lines even the
    lightest shaders dropped 7 to 8 frames a second, so 1080 is never offered there. A Pi 5 and x86 keep every
    choice; nothing is measured on them."""
    return HEIGHTS[:profile.shader_heights(board)]


def default_height(board):
    """The one height for every shader: 540 lines on a Pi 4 (all 46 bundled shaders keep up there at a 1920 x 1080
    output; the Pi 4's own default is Automatic, which draws most of them at 720: shaderlive, D93) and on a board that
    is unknown or weaker; 720 on a Pi 5 and x86, which is a guess until someone measures them."""
    return profile.shader_default(board)


# ---- numbers ---------------------------------------------------------------------------------------------------------
def _num(v, what, limit=1e6):
    try:            # a whole number of 400 digits makes isfinite raise instead of answering
        ok = not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v) and abs(v) <= limit
    except (OverflowError, ValueError):
        ok = False
    if not ok:
        raise ShaderError("%s must be a number" % what)
    return float(v)


def _f(x, digits=7):
    """A GLSL float literal (finite numbers only). A magnitude below 1e-30 is written as 0: a 32-bit number cannot
    hold 1e-40, and what a compiler makes of such a literal is its own business."""
    v = _num(x, "a value", 1e9)
    s = "%.*g" % (digits, 0.0 if abs(v) < 1e-30 else v)
    return s if ("." in s or "e" in s) else s + ".0"


def _text(v, limit=MAX_TEXT):
    """A short line of plain text for the panel. Dropped: control characters, and the characters that are not seen
    but change what is seen (text direction overrides, zero-width marks, line and paragraph separators)."""
    if not isinstance(v, str):
        return ""
    return "".join(ch for ch in v if unicodedata.category(ch) not in HIDDEN)[:limit].strip()


# Two keys of this project's own in an ISF header (D183): where the shader came from, and its licence in words. Other ISF
# programs pass over keys they do not know.
KEY_SOURCE, KEY_LICENCE = "NXLX_SOURCE", "NXLX_LICENSE"
NON_COMMERCIAL = "non-commercial"
_NC = re.compile(r"non[-\s]{0,3}commercial|\bnot\s+for\s+commercial\b|\b(?:by|sa|cc)[-\s]nc\b|\bnc[-\s](?:sa|nd)\b", re.I)
_WEB = re.compile(r"https?://[A-Za-z0-9][^\s\"'<>\\]*")


def non_commercial(text):
    """Whether a licence's words, or a comment's, name a non-commercial licence. Words only, so it errs to the mark:
    "commercial or non-commercial" has it too, as the same words stand in notices that forbid both."""
    return bool(_NC.search(text))


def web_address(v):
    """`v` if it is an http or https address a panel may offer as a link, else "": at most MAX_TEXT characters, all of
    them visible, no blank space, quotes, < > or backslash, and no user name before the host (an @ there makes
    https://known.example@other.example open the other one). Where it leads is not looked at."""
    if not isinstance(v, str) or len(v) > MAX_TEXT or not _WEB.fullmatch(v):
        return ""
    if not v.isprintable() or any(unicodedata.category(ch) in HIDDEN for ch in v):
        return ""
    return "" if "@" in re.split(r"[/?#]", v.split("://", 1)[1], maxsplit=1)[0] else v


# ---- the ISF header ----------------------------------------------------------------------------------------------------
def _input(spec, seen, kind=GENERATOR):
    if not isinstance(spec, dict):
        raise ShaderError("each input must be an object")
    name = spec.get("NAME")
    if not isinstance(name, str) or not INPUT_NAME.fullmatch(name):
        raise ShaderError("an input name must be 1 to 32 letters, digits or _ and start with a letter")
    low = name.lower()
    # One rule for a name that is a reserved word in some letter case: renamed() says whether it is written into the
    # shader under a mctl_in_ name (see there) or refused. The prefixes, a double underscore and the player's own
    # patterns are refused whatever renamed() says.
    if (low.startswith(("gl_", "mctl_", "isf_", "hooked")) or "__" in name or _OWN.fullmatch(name)
            or (low in RESERVED_LOWER and not renamed(name))):
        raise ShaderError("the input name %s is taken by the shader language or the player" % name)
    if name in seen:
        raise ShaderError("two inputs are called %s" % name)
    seen.add(name)
    want, kind = kind, spec.get("TYPE")
    if want == FILTER:
        if kind == "image" and name == IMAGE:
            return {"name": name, "type": "image"}
        if kind == "image":
            raise ShaderError("input %s is a second picture: an effect reads only the picture that is playing (the input called %s)" % (name, IMAGE))
        if kind == "cube":
            raise ShaderError("input %s is a cube map, which is not supported" % name)
        if name == IMAGE:
            raise ShaderError("the input called %s must be of the TYPE image (it is the picture that is playing)" % IMAGE)
    if kind in ("image", "cube"):
        raise ShaderError("input %s is a picture: only generator shaders are supported, not filters that need an image%s"
                          % (name, " (a filter of the playing picture is added under Effects)" if kind == "image" and name == IMAGE else ""))
    if kind in ("audio", "audioFFT"):
        raise ShaderError("input %s wants sound (audio or FFT), which is not supported" % name)
    if kind not in TYPES:
        raise ShaderError("input %s has the type %s, which is not supported" % (name, _text(str(kind), 20) or "?"))
    out = {"name": name, "type": kind, "label": _text(spec.get("LABEL"), 60) or name}
    if kind == "float":
        lo, hi = _num(spec.get("MIN", 0.0), "MIN of " + name), _num(spec.get("MAX", 1.0), "MAX of " + name)
        if lo > hi:
            raise ShaderError("input %s has MIN above MAX" % name)
        out.update(min=lo, max=hi, default=min(hi, max(lo, _num(spec.get("DEFAULT", (lo + hi) / 2.0), "DEFAULT of " + name))))
    elif kind == "bool":
        # true and false, and the numbers 0 and 1 (0.0 and 1.0 are the same numbers), as real files write a switch.
        # And four texts, letter for letter (_BOOL_TEXT): files written for other ISF hosts carry them. The list is
        # closed, so a typo is still an error ("TRUE", "yes", " 1", "1.0" and "" are refused). Nothing of the text
        # goes on: the value is a Python bool from here, and reaches the shader only as `true` or `false`.
        d = spec.get("DEFAULT", False)
        if isinstance(d, str) and d in _BOOL_TEXT:
            d = _BOOL_TEXT[d]
        elif not isinstance(d, bool) and not (isinstance(d, (int, float)) and d in (0, 1)):
            raise ShaderError("DEFAULT of %s must be true or false (also taken: the numbers 0 and 1, and \"0\", \"1\", \"true\", \"false\" "
                              "in quotes, in lower case)" % name)
        out["default"] = bool(d)
    elif kind == "long":
        values = spec.get("VALUES")
        d = spec.get("DEFAULT", 0)
        if values is not None:
            if (not isinstance(values, list) or not 1 <= len(values) <= 64
                    or not all(isinstance(v, int) and not isinstance(v, bool) and abs(v) <= 100000 for v in values)):
                raise ShaderError("VALUES of %s must be 1 to 64 whole numbers" % name)
            out["values"] = list(values)
            labels = spec.get("LABELS")
            labels = labels if isinstance(labels, list) else []
            out["labels"] = [(_text(labels[n], 40) if n < len(labels) else "") or str(v) for n, v in enumerate(values)]
            if "DEFAULT" not in spec:
                d = values[0]
        else:
            lo = spec.get("MIN", 0) if "MIN" in spec or "MAX" in spec else -100000
            hi = spec.get("MAX", 100000)
            lo, hi = _num(lo, "MIN of " + name, 100000), _num(hi, "MAX of " + name, 100000)
            if lo != int(lo) or hi != int(hi) or lo > hi:
                raise ShaderError("MIN and MAX of %s must be whole numbers, MIN not above MAX" % name)
            out.update(min=int(lo), max=int(hi))
            if "DEFAULT" not in spec:
                d = min(int(hi), max(int(lo), 0))
        try:
            d = _num(d, "DEFAULT of " + name, 100000)
        except ShaderError:
            raise ShaderError("DEFAULT of %s must be a whole number" % name)
        if d != int(d):
            raise ShaderError("DEFAULT of %s must be a whole number" % name)
        if values is not None and int(d) not in values:
            raise ShaderError("DEFAULT of %s is not one of its VALUES" % name)
        out["default"] = int(d) if values is not None else min(out["max"], max(out["min"], int(d)))
    elif kind == "color":
        d = spec.get("DEFAULT", [1.0, 1.0, 1.0, 1.0])
        if not isinstance(d, list) or len(d) not in (3, 4):
            raise ShaderError("DEFAULT of %s must be [r, g, b, a]" % name)
        rgba = [min(1.0, max(0.0, _num(c, "DEFAULT of " + name))) for c in d]
        out["default"] = rgba + [1.0] * (4 - len(rgba))
    elif kind == "point2D":
        d = spec.get("DEFAULT", [0.0, 0.0])
        if not isinstance(d, list) or len(d) != 2:
            raise ShaderError("DEFAULT of %s must be [x, y]" % name)
        out["default"] = [_num(c, "DEFAULT of " + name) for c in d]
        if "MIN" in spec or "MAX" in spec:
            lo, hi = spec.get("MIN", [0.0, 0.0]), spec.get("MAX", [1.0, 1.0])
            if not (isinstance(lo, list) and isinstance(hi, list) and len(lo) == 2 and len(hi) == 2):
                raise ShaderError("MIN and MAX of %s must be [x, y]" % name)
            lo, hi = [_num(c, "MIN of " + name) for c in lo], [_num(c, "MAX of " + name) for c in hi]
            if lo[0] > hi[0] or lo[1] > hi[1]:
                raise ShaderError("input %s has MIN above MAX" % name)
            out.update(min=lo, max=hi)
            out["default"] = [min(hi[n], max(lo[n], out["default"][n])) for n in (0, 1)]
    else:                                   # an event: a button in ISF; it is never pressed here
        out["default"] = False
    return out


def renamed(name):
    """Whether an input of this name is written into the shader under a mctl_in_ name instead of its own. One rule:
    the name is a reserved word in another letter case than the one the word is reserved in, and the word is the
    language's or ISF's (`time` beside ISF's TIME, `Date`, `Float`, `Mix`). GLSL tells letter cases apart, so such a
    name clashes with nothing; it was refused only because the list is compared in lower case. It is renamed all
    the same, so that no near-spelling of a built-in word is ever an input's name in the text the GPU gets.
    A name that IS a reserved word, letter for letter (TIME, float, sin, frame), cannot be renamed, since the code's
    own uses of the word would be renamed with it, and stays refused; so do the player's own words in any letter
    case. The one exception is older than the rule: `color`, in any letter case (_INPUT_RENAMED)."""
    low = name.lower()
    return low in _INPUT_RENAMED or (low in RESERVED_LOWER and name not in RESERVED and low not in _PLAYER_WORDS)


def ident(name):
    """The name an input has inside the generated shader: its own, or a mctl_in_ name (see renamed)."""
    return "mctl_in_" + name if renamed(name) else name


def _no_constant(word):
    raise ShaderError("the JSON header holds %s, which is not a number a shader can use" % word)


def _no_repeats(pairs):
    out = {}
    for key, value in pairs:
        if key in out:              # the last one would win: an INPUTS list that is checked, and another that is used
            raise ShaderError("the JSON header has %s twice" % _text(str(key), 40))
        out[key] = value
    return out


def default_in_vibes(parsed):
    """Whether a bundled shader is in the Vibes rotation before anyone chose: all but those of the category
    "Performance", which would not suit a room's ambience."""
    return PERFORMANCE not in (c.lower() for c in parsed.get("categories", ()))


def strip_comments(body):
    """The code without its comments (each replaced by a space, line breaks kept so line numbers stay true). The
    checks below read what the compiler will read: a directive hidden behind /**/ is a directive."""
    out, i, n = [], 0, len(body)
    while i < n:
        two = body[i:i + 2]
        if two == "//":
            j = body.find("\n", i)
            i = n if j < 0 else j
            out.append(" ")
        elif two == "/*":
            j = body.find("*/", i + 2)
            if j < 0:
                raise ShaderError("a /* comment in the code is never closed")
            out.append(" " + "\n" * body.count("\n", i, j))
            i = j + 2
        else:
            out.append(body[i])
            i += 1
    return "".join(out)


def _read_calls(text, keep=True):
    """`text` with every permitted read of the playing picture exchanged for the player's own function, or (with
    `keep` false, to see what is left) for nothing. Line breaks inside a call are kept, so the compiler's line
    numbers stay those of the file."""
    for pattern, new in _IMG_CALLS:
        text = pattern.sub(lambda m, new=new: (new if keep else " ") + "\n" * "".join(m.groups()).count("\n"), text)
    return text


def find_header(source):
    """Where the JSON header comment starts in a file's text (line ends already \\n): the index of its "/*".
    Before it only blank space, // comments and /* */ comments may stand, at most MAX_LEADING bytes of them
    (counted in this text: after the byte order mark is dropped and the line ends are made \\n).
    Blank space is _BLANK and nothing else: space, tab, line break, form feed, vertical tab.
    The header is the first /* comment whose first character after blank space is {. That comment is the header
    whatever else it holds: if its JSON cannot be read the file is refused, and no later comment is tried. A comment
    that begins with anything else is a plain comment and is passed over. A // comment ends at its line break and
    whatever it holds is comment text, a "/*{" too. Comments do not nest: a "/*{" inside a /* comment is part of
    that comment, which ends at the first "*/". Raises ShaderError.
    No pattern, only str.find and plain loops, and no place is looked at more than a few times, so the time is
    linear in the file's size. No comment that starts after MAX_LEADING is looked at; a run of blank space, a //
    line or a /* comment that starts before it is read to its end, which may be the end of the file."""
    i, n, passed = 0, len(source), False
    while i <= MAX_LEADING:
        while i < n and source[i] in _BLANK:
            i += 1
        if source.startswith("//", i):
            j = source.find("\n", i)
            i = n if j < 0 else j + 1
        elif source.startswith("/*", i):
            k = i + 2
            while k < n and source[k] in _BLANK:
                k += 1
            if source.startswith("{", k):
                if len(source[:i].encode("utf-8", "replace")) > MAX_LEADING:
                    break
                return i
            j = source.find("*/", i + 2)
            if j < 0:
                raise ShaderError("a /* comment before the JSON header is never closed")
            i, passed = j + 2, True
        elif i > MAX_LEADING:
            break
        elif passed:
            # a header that lost its { must not read as "this is no ISF file at all"
            raise ShaderError("not an ISF file: no /*{ ... }*/ comment with the JSON header stands before the code (a /* comment at the "
                              "top does not begin with {, so it was read as a plain comment)")
        else:
            raise ShaderError("not an ISF file: it must start with a /*{ ... }*/ comment that holds the JSON header (only blank space "
                              "and comments may stand before it)")
    raise ShaderError("more than %d KB of blank space and comments stand before the JSON header" % (MAX_LEADING // 1024))


# ---- passes and buffers (D106 step c: the New renderer only) ------------------------------------------------------------
MAX_PASSES = 4
MAX_TARGETS = 4
_PASS_KEYS = frozenset(("TARGET", "PERSISTENT", "FLOAT", "WIDTH", "HEIGHT", "DESCRIPTION"))
_SIZE = re.compile(r"\$(WIDTH|HEIGHT)(?:\s*([*/])\s*([0-9]+(?:\.[0-9]+)?))?")
_NEW_ONLY = " on classic mpv (the New renderer draws it: System > Screen output)"


def _flag(v, what):
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v in _BOOL_TEXT:
        return _BOOL_TEXT[v]
    raise ShaderError("%s must be true or false" % what)


def _pass_size(v, axis, what):
    """A pass's WIDTH or HEIGHT: a whole number of pixels, or $WIDTH or $HEIGHT, times or divided by a number. As
    the program file writes it: "p<pixels>", or "w<factor>" / "h<factor>" of the drawing's own width or height."""
    if v is None:
        return "w1" if axis == "WIDTH" else "h1"
    if not isinstance(v, bool) and isinstance(v, (int, float)):
        n = _num(v, what, 4096)
        if n != int(n) or not 1 <= n <= 4096:
            raise ShaderError("%s must be a whole number of pixels from 1 to 4096" % what)
        return "p%d" % n
    if isinstance(v, str):
        m = _SIZE.fullmatch(v.replace(" ", ""))
        if m:
            factor = 1.0
            if m.group(2):
                x = float(m.group(3))
                if not 0.0 < x <= 16.0:
                    raise ShaderError("%s: the number must be above 0 and at most 16" % what)
                factor = x if m.group(2) == "*" else 1.0 / x
            if not 1.0 / 16 <= factor <= 4.0:
                raise ShaderError("%s must be between a sixteenth and four times the drawing's size" % what)
            return "%s%s" % ("w" if m.group(1) == "WIDTH" else "h", _f(factor, 9))
        try:
            return _pass_size(float(v), axis, what)
        except ValueError:
            pass
    raise ShaderError("%s must be a number of pixels, or $WIDTH or $HEIGHT times or divided by a number" % what)


def _passes(passes, persistent):
    """(targets, plan) of an ISF file's PASSES (and ISF 1's PERSISTENT_BUFFERS): targets [{"name", "persistent",
    "float", "w", "h"}], plan the target index each pass draws into (None: the picture itself, the last pass)."""
    if not isinstance(passes, list) or not 1 <= len(passes) <= MAX_PASSES or not all(isinstance(p, dict) for p in passes):
        raise ShaderError("PASSES must be a list of 1 to %d objects" % MAX_PASSES)
    keep = set()
    if persistent:
        if not isinstance(persistent, list) or not all(isinstance(n, str) for n in persistent):
            raise ShaderError("PERSISTENT_BUFFERS must be a list of names")
        keep = set(persistent)
    targets, plan, index = [], [], {}
    for n, p in enumerate(passes):
        extra = sorted(k for k in p if k not in _PASS_KEYS)
        if extra:
            raise ShaderError("pass %d has %s, which is not supported" % (n + 1, _text(str(extra[0]), 20)))
        name = p.get("TARGET")
        last = n == len(passes) - 1
        if name is None or name == "":
            if not last:
                raise ShaderError("pass %d draws into no TARGET: only the last pass draws the picture itself" % (n + 1))
            extra = next((k for k in ("WIDTH", "HEIGHT", "FLOAT", "PERSISTENT") if k in p), None)
            if extra:
                raise ShaderError("the last pass draws the picture itself, so it has no %s" % extra)
            plan.append(None)
            continue
        if last:
            raise ShaderError("the last pass draws into a TARGET (%s): the last pass must draw the picture itself" % _text(str(name), 32))
        if not isinstance(name, str) or not INPUT_NAME.fullmatch(name) or name.lower() in RESERVED_LOWER or _OWN.fullmatch(name) \
                or name.lower().startswith(("gl_", "mctl_", "isf_", "hooked")) or "__" in name or name == IMAGE:
            raise ShaderError("pass %d's TARGET must be a plain name of 1 to 32 letters, digits or _ that is not the language's or the player's" % (n + 1))
        if name not in index:
            if len(targets) == MAX_TARGETS:
                raise ShaderError("more than %d buffers (TARGET)" % MAX_TARGETS)
            index[name] = len(targets)
            targets.append({"name": name, "persistent": False, "float": False,
                            "w": _pass_size(p.get("WIDTH"), "WIDTH", "WIDTH of pass %d" % (n + 1)),
                            "h": _pass_size(p.get("HEIGHT"), "HEIGHT", "HEIGHT of pass %d" % (n + 1))})
        t = targets[index[name]]
        for axis in ("WIDTH", "HEIGHT"):
            if axis in p and _pass_size(p[axis], axis, "%s of pass %d" % (axis, n + 1)) != t[axis[0].lower()]:
                raise ShaderError("pass %d draws into %s at another %s than an earlier pass" % (n + 1, _text(name, 32), axis))
        if "PERSISTENT" in p:
            t["persistent"] = t["persistent"] or _flag(p["PERSISTENT"], "PERSISTENT of pass %d" % (n + 1))
        if "FLOAT" in p:
            t["float"] = t["float"] or _flag(p["FLOAT"], "FLOAT of pass %d" % (n + 1))
        plan.append(index[name])
    for name in keep:
        if name in index:
            targets[index[name]]["persistent"] = True
    # what one run draws, as a share of the picture's area (a size in pixels is judged by the renderer, which knows
    # the picture's size): at most 4 (the review of #170)
    share = lambda s: float(s[1:]) if s[0] in "wh" else 0.0
    run = 1.0 + sum(share(targets[k]["w"]) * share(targets[k]["h"]) for k in plan if k is not None)
    if run > 4.0 + 1e-6:
        raise ShaderError("its passes would draw %.1f times the picture's area every frame (at most 4)" % run)
    return targets, plan


def _target_calls(text, targets, keep=True):
    """`text` with every IMG_ call on a buffer exchanged for the renderer's own function (mctl_t<i>_...), or (with
    `keep` false, to see what is left) for nothing. Line breaks inside a call are kept."""
    for i, t in enumerate(targets):
        n = re.escape(t["name"])
        for pattern, new in ((r"\bIMG_THIS_(?:NORM_)?PIXEL(\s*)\((\s*)%s(\s*)\)" % n, "mctl_t%d_this()" % i),
                             (r"\bIMG_NORM_PIXEL(\s*)\((\s*)%s(\s*)," % n, "mctl_t%d_norm(" % i),
                             (r"\bIMG_PIXEL(\s*)\((\s*)%s(\s*)," % n, "mctl_t%d_px(" % i),
                             (r"\bIMG_SIZE(\s*)\((\s*)%s(\s*)\)" % n, "mctl_t%d_size()" % i)):
            text = re.sub(pattern, lambda m, new=new: (new if keep else " ") + "\n" * "".join(m.groups()).count("\n"), text)
    return text


def parse(source, kind=GENERATOR, passes=False):
    """An ISF file from untrusted text: {"description", "credit", "cost", "inputs", "body", "line", "kind"}. With
    `passes` (the New renderer, D106 step c), PASSES and persistent buffers are taken too: "targets" and "plan" say
    them. Without, they are refused, as classic mpv cannot draw them. `body` is
    the shader code after the JSON comment and `line` the line of the file it starts on. `kind` is what the caller
    will use it as: a generator (no picture input, no IMG_ call) or a filter (exactly one picture input, inputImage,
    read with the IMG_ calls on that input only). Raises ShaderError."""
    if kind not in (GENERATOR, FILTER):
        raise ShaderError("unknown kind of shader")
    if isinstance(source, bytes):
        if len(source) > MAX_SOURCE:
            raise ShaderError("the file is larger than %d KB" % (MAX_SOURCE // 1024))
        try:
            source = source.decode("utf-8")
        except UnicodeDecodeError:
            raise ShaderError("the file is not plain text")
    if not isinstance(source, str):
        raise ShaderError("the shader must be text")
    if len(source.encode("utf-8", "replace")) > MAX_SOURCE:
        raise ShaderError("the file is larger than %d KB" % (MAX_SOURCE // 1024))
    source = source.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    if "//!" in source:
        raise ShaderError("the text //! is not allowed anywhere in the file (the player reads it as a command)")
    # The comments before the header (credits, as a rule) are passed over here and go nowhere: `body` starts after
    # the header, so they never reach the player, and `line` below counts their lines, so the compiler's line numbers
    # stay those of the file. The stored file is the upload's own bytes (Engine.upload), comments and all,
    # unless the node corrected it (correct(), D177): then only the code changed, and the text as it came is kept beside it.
    start = find_header(source)
    end = source.find("*/", start + 2)
    # in bytes, as the file's size and MAX_LEADING are: counted in characters, a header of 8,000 three-byte
    # characters was 24 KB and passed
    if end < 0 or end - start > MAX_HEADER or len(source[start:end].encode("utf-8", "replace")) > MAX_HEADER:
        raise ShaderError("the JSON header comment is not closed, or is larger than %d KB" % (MAX_HEADER // 1024))
    try:
        head = json.loads(source[start + 2:end], parse_constant=_no_constant, object_pairs_hook=_no_repeats)
    except ShaderError:
        raise
    except (ValueError, RecursionError):
        raise ShaderError("the JSON header at the top cannot be read")
    if not isinstance(head, dict):
        raise ShaderError("the JSON header must be an object")
    targets, plan = [], [None]
    if passes and (head.get("PASSES") or head.get("PERSISTENT_BUFFERS")):
        targets, plan = _passes(head.get("PASSES") or [{}], head.get("PERSISTENT_BUFFERS"))
    passes_in = head.get("PASSES") if not passes else None
    if passes_in:
        if not isinstance(passes_in, list) or len(passes_in) > 1 or not isinstance(passes_in[0], dict):
            raise ShaderError("it draws in several passes (PASSES), which is not supported" + _NEW_ONLY)
        if passes_in[0].get("PERSISTENT") or passes_in[0].get("TARGET") or passes_in[0].get("FLOAT"):
            raise ShaderError("it keeps a picture between frames (a persistent buffer), which is not supported" + _NEW_ONLY)
        if passes_in[0]:
            raise ShaderError("it sets its own drawing size (PASSES), which is not supported" + _NEW_ONLY)
    if head.get("PERSISTENT_BUFFERS") and not passes:
        raise ShaderError("it keeps a picture between frames (a persistent buffer), which is not supported" + _NEW_ONLY)
    if head.get("IMPORTED"):
        raise ShaderError("it loads pictures from other files (IMPORTED), which is not supported")
    inputs = head.get("INPUTS", [])
    if not isinstance(inputs, list) or len(inputs) > MAX_INPUTS:
        raise ShaderError("INPUTS must be a list of at most %d" % MAX_INPUTS)
    seen = set()
    clean = [_input(i, seen, kind) for i in inputs]
    pictures = [i for i in clean if i["type"] == "image"]
    clean = [i for i in clean if i["type"] != "image"]
    if kind == FILTER and len(pictures) != 1:
        raise ShaderError("not a filter: it has no picture input called %s (a shader that draws from nothing is added under Shaders)" % IMAGE)
    body = source[end + 2:]
    # Comments go first and are never passed on, so they may hold any text (real ISF files have dashes, arrows and
    # bullets in theirs, and a backslash at times). What is left is what the compiler will read, and that must be
    # plain ASCII without a backslash. A // comment ends at its line break here whatever its last character is, and
    # the comment is not passed on, so a backslash at its end continues nothing.
    body = strip_comments(body)
    if "\\" in body:
        raise ShaderError("the character \\ is not allowed in the code (no line continuations)")
    bad = sorted({ch for ch in body if not (" " <= ch <= "~" or ch in "\n\t")})
    if bad:
        raise ShaderError("the shader code may hold plain ASCII text only (found %r)" % bad[0])
    if "##" in body:                        # two pieces joined into a name that the checks below never saw
        raise ShaderError("the text ## is not allowed in the code (no joining of names)")
    for m in _DIRECTIVE.finditer(body):
        if m.group(1) not in _ALLOWED_DIRECTIVES:
            raise ShaderError("the line #%s is not allowed (no includes, versions, extensions or pragmas)" % (m.group(1) or "?"))
        word = m.group(2) or ""
        if m.group(1) in ("define", "undef") and (word.lower() in RESERVED_LOWER or _OWN.fullmatch(word)
                                                   or word.lower().startswith(("gl_", "isf_")) or "__" in word):
            raise ShaderError("#%s %s is not allowed: the name belongs to the shader language or the player" % (m.group(1), word))
    if _GLOBAL_IO.search(body):
        raise ShaderError("the code declares its own uniform, varying, in or out, which the player cannot fill")
    names = {i["name"] for i in clean}
    hit = next((t["name"] for t in targets if t["name"] in names), None)
    if hit:
        raise ShaderError("a buffer (TARGET) and an input are both called %s" % hit)
    whole = body
    body = _target_calls(body, targets, keep=False)       # what is left once the buffers' reads are taken out
    for t in targets:
        if re.search(r"\b%s\b" % re.escape(t["name"]), body):
            raise ShaderError("the buffer %s may only be read with IMG_PIXEL, IMG_NORM_PIXEL, IMG_THIS_PIXEL, IMG_THIS_NORM_PIXEL and IMG_SIZE"
                              % t["name"])
    if kind == FILTER:
        if _HOST_NAMES.search(body):
            raise ShaderError("it uses %s, a name of the program it was written in (ISF version 1), which the player does not have"
                              % _HOST_NAMES.search(body).group(0))
        if _PLANES.search(body):
            raise ShaderError("the name %s belongs to the player; rename it" % _PLANES.search(body).group(0))
        taken = next((i["name"] for i in clean if _PLANES.fullmatch(i["name"]) or _PLAYER_CLOCK.fullmatch(i["name"])), None)
        if taken:
            raise ShaderError("an input is called %s, a name that belongs to the player; rename it" % taken)
        if _PLAYER_CLOCK.search(body):
            raise ShaderError("the name %s belongs to the player (it changes with every frame, and is not part of ISF); rename it, and use TIME "
                              "or FRAMEINDEX for something that moves" % _PLAYER_CLOCK.search(body).group(0))
        rest = _read_calls(body, False)
        if _IMG.search(rest):
            raise ShaderError("it reads a picture other than the one that is playing: %s is allowed on %s only" % (_IMG.search(rest).group(0), IMAGE))
        if re.search(r"\b%s\b" % IMAGE, rest):
            raise ShaderError("%s may only be read with IMG_PIXEL, IMG_NORM_PIXEL, IMG_THIS_PIXEL, IMG_THIS_NORM_PIXEL and IMG_SIZE"
                              " (not as a texture of its own, and not under another name)" % IMAGE)
    elif _IMG.search(body):
        raise ShaderError("it reads a picture (IMG_PIXEL and the like): only generator shaders are supported")
    own = next((m for m in _OWN.finditer(body) if m.group(0) != _RENAMED), None)
    if own:
        raise ShaderError("the name %s is used by the player; rename it" % own.group(0))
    if len(_MAIN.findall(body)) != 1:
        raise ShaderError("the code must have exactly one void main()")
    # The code as the player will get it, made once per file: comments gone, ISF's names exchanged for ours (and, on
    # the New renderer, the buffers' reads for its own functions).
    code = re.sub(r"\bgl_FragColor\b", "mctl_color", _target_calls(whole, targets))
    code = re.sub(r"\bgl_FragCoord\b", "mctl_coord", code)
    code = re.sub(r"\b%s\b" % _RENAMED, "mctl_u_" + _RENAMED, code)
    for i in clean:
        if ident(i["name"]) != i["name"]:
            code = re.sub(r"\b%s\b" % i["name"], ident(i["name"]), code)
    if kind == FILTER:
        code = _read_calls(code)
    code = _MAIN.sub("void mctl_main()", code).rstrip()
    cats = head.get("CATEGORIES")
    cats = [c for c in (_text(c, 40) for c in (cats if isinstance(cats, list) else [])[:16]) if c]
    out = {"description": _text(head.get("DESCRIPTION")), "credit": _text(head.get("CREDIT")), "cost": _text(head.get("COST")),
           "categories": cats, "inputs": clean, "body": body, "code": code, "line": source.count("\n", 0, end + 2) + 1, "kind": kind,
           "targets": targets, "plan": plan,
           "source_url": web_address(head.get(KEY_SOURCE)), "licence_text": _text(head.get(KEY_LICENCE))}
    out["licence"] = NON_COMMERCIAL if non_commercial(out["licence_text"]) else ""
    if kind == FILTER:
        # Flash safety (see SHADERS.md): a filter that reads the clock moves by itself, and one whose own words say
        # strobe or flash is made to; both are kept at their own pace unless the box's "faster" opt-in is on.
        out["clock"] = bool(_CLOCK.search(body))
        out["flashes"] = bool(_FLASH.search(" ".join(cats + [out["description"]])))
    return out


def clean_value(i, v):
    """One input's value from untrusted input, by the input's type; raises ShaderError. Numbers are kept inside MIN
    and MAX; everything else must be exactly of its kind (true is not 1, "2" is not 2)."""
    name, kind = i["name"], i["type"]
    if kind == "float":
        return min(i["max"], max(i["min"], _num(v, name)))
    if kind in ("bool", "event"):
        if not isinstance(v, bool):
            raise ShaderError("%s must be true or false" % name)
        return v
    if kind == "long":
        try:
            whole = not isinstance(v, bool) and isinstance(v, (int, float)) and v == int(v) and abs(v) <= 100000
        except (OverflowError, ValueError):
            whole = False
        if not whole:
            raise ShaderError("%s must be a whole number" % name)
        if "values" in i:
            if int(v) not in i["values"]:
                raise ShaderError("%s must be one of %s" % (name, ", ".join(str(x) for x in i["values"])))
            return int(v)
        return min(i["max"], max(i["min"], int(v)))
    if kind == "color":
        if not isinstance(v, list) or len(v) not in (3, 4):
            raise ShaderError("%s must be [r, g, b] or [r, g, b, a], each 0 to 1" % name)
        rgba = [min(1.0, max(0.0, _num(c, name))) for c in v]
        return rgba + [1.0] * (4 - len(rgba))
    if not isinstance(v, list) or len(v) != 2:
        raise ShaderError("%s must be [x, y]" % name)
    xy = [_num(c, name) for c in v]
    if "min" in i:
        xy = [min(i["max"][n], max(i["min"][n], xy[n])) for n in (0, 1)]
    return xy


def clean_values(parsed, values):
    """{name: value} for the inputs, from untrusted input: unknown names are refused, each value is checked by its
    input's type (see clean_value)."""
    if values is None:
        return {}
    if not isinstance(values, dict) or len(values) > MAX_INPUTS:
        raise ShaderError("values must be an object of input name and value")
    inputs = {i["name"]: i for i in parsed["inputs"]}
    out = {}
    for name, v in values.items():
        if name not in inputs:
            raise ShaderError("no input called %s" % _text(str(name), 32))
        out[name] = clean_value(inputs[name], v)
    return out


def clean_controls(controls, base=None):
    """The controls every shader has, from untrusted input: {"speed": 0 to 4 (1 is the shader's own pace, 0 freezes
    it), "hue": -180 to 180 degrees of palette shift, "brightness": 0 to 2 (1 leaves it as it is)}. Keys that are
    left out keep the value in `base` (or the neutral one); an unknown key or a value that is not a number is refused,
    a number outside its range is kept inside it."""
    out = dict({"speed": 1.0, "hue": 0.0, "brightness": 1.0} if base is None else base)
    if controls is None:
        return out
    if not isinstance(controls, dict):
        raise ShaderError("controls must be an object of speed, hue and brightness")
    for name, v in controls.items():
        if name == "speed":
            out[name] = min(SPEED_MAX, max(SPEED_MIN, _num(v, "speed")))
        elif name == "hue":
            out[name] = min(180.0, max(-180.0, _num(v, "hue")))
        elif name == "brightness":
            out[name] = min(GAIN_MAX, max(GAIN_MIN, _num(v, "brightness")))
        else:
            raise ShaderError("no control called %s (there are speed, hue and brightness)" % _text(str(name), 32))
    return out


def turn(*degrees):
    """Palette shifts added up, brought back into -180 to 180."""
    return (sum(degrees) + 180.0) % 360.0 - 180.0


def shape_of(parsed, values):
    """The part of a set of values that can change what the GPU compiler makes of the code (switches and whole
    numbers; plain numbers and colours cannot): a text that was taken with one shape is watched again with another."""
    kinds = {i["name"]: i["type"] for i in parsed["inputs"]}
    return repr(sorted((n, v) for n, v in values.items() if kinds.get(n) in ("bool", "long", "event")))


def hue_matrix(degrees):
    """The 3x3 matrix (row-major) that turns colours around the grey axis by `degrees`: a palette shift that keeps
    black, white and greys as they are."""
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    k, r = (1.0 - c) / 3.0, s / math.sqrt(3.0)
    return [c + k, k - r, k + r, k + r, c + k, k - r, k - r, k + r, c + k]


def input_lines(parsed, values):
    """The inputs as constants of the shader text: the value given, else the file's DEFAULT. `values` are checked."""
    lines = []
    for i in parsed["inputs"]:
        d, name = values.get(i["name"], i["default"]), ident(i["name"])
        if i["type"] == "float":
            lines.append("const float %s = %s;" % (name, _f(d)))
        elif i["type"] in ("bool", "event"):
            lines.append("const bool %s = %s;" % (name, "true" if d else "false"))
        elif i["type"] == "long":
            lines.append("const int %s = %d;" % (name, d))
        elif i["type"] == "color":
            lines.append("const vec4 %s = vec4(%s);" % (name, ", ".join(_f(c) for c in d)))
        else:
            lines.append("const vec2 %s = vec2(%s, %s);" % (name, _f(d[0]), _f(d[1])))
    return lines


# ---- corrections on upload (D177) ------------------------------------------------------------------------------------
# A file that works on desktop OpenGL (the ISF site, a Mac) can still be refused by the node's GPU, which speaks GLSL ES.
# What can be fixed mechanically and safely is fixed in the uploaded text before it is stored; anything the rewrite
# cannot be sure of leaves the file as it was. One correction so far: a global variable that is set from a value that
# is not a constant expression ("float speed = TIME;"), which GLSL ES refuses. It is declared without the value and
# set at the start of main, in the same order, before anything else main does. Desktop GL runs those initialisers
# before main as well, so the picture is the same; on mpv's desktop GL it is better, as TIME is only set once the
# player's own code runs.
_LEX = re.compile(r"[ \t\n\x0b\x0c]+|//[^\n]*|/\*.*?\*/|0[xX][0-9a-fA-F]+[uU]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[uUfF]?"
                  r"|[A-Za-z_]\w*|.", re.S)
_TYPES = frozenset("float int uint bool vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 "
                   "mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4".split())
# built-in functions whose value is a constant expression when their arguments are (GLSL ES 3.00, 4.3.3)
_CONST_FUNCS = frozenset("radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log exp2 log2 "
                         "sqrt inversesqrt abs sign floor trunc round roundEven ceil fract mod min max clamp mix step smoothstep "
                         "length distance dot cross normalize faceforward reflect refract matrixCompMult outerProduct transpose "
                         "determinant inverse lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual any all not".split())
_QUALIFIERS = frozenset("highp mediump lowp invariant precise".split())
_IO_WORDS = frozenset("const uniform in out inout attribute varying buffer shared layout struct".split())


class _Unsure(Exception):
    """The rewrite cannot be sure of this file: it is left as it was."""


def _lex(text):
    """[(text, start)] of the code tokens of `text` (comments and blank space left out) and [(directive, start, end)]."""
    toks, i, n = [], 0, len(text)
    line_blank = True
    while i < n:
        if text[i] == "#" and line_blank:
            j = text.find("\n", i)
            j = n if j < 0 else j
            toks.append(("#", i, j, text[i:j]))
            i = j
            continue
        m = _LEX.match(text, i)
        t = m.group(0)
        if t[0] in " \t\n\x0b\x0c":
            if "\n" in t:
                line_blank = True
        elif t.startswith("/*"):
            if "\n" in t:
                line_blank = True       # the comment stands for a space and its line breaks, as parse() reads it
        elif t.startswith("//"):
            pass
        else:
            line_blank = False
            toks.append((t, i, m.end(), None))
        i = m.end()
    return toks


def _flat(text):
    """An expression's text on one line: comments out, every run of blank space one space."""
    return " ".join(strip_comments(text).split())


def _split_top(toks, sep=","):
    """`toks` cut at `sep` where no bracket is open."""
    parts, cur, depth = [], [], 0
    for t in toks:
        if t[0] in "([{":
            depth += 1
        elif t[0] in ")]}":
            depth -= 1
        if t[0] == sep and depth == 0:
            parts.append(cur)
            cur = []
        else:
            cur.append(t)
    parts.append(cur)
    return parts


def _constant(expr, consts, macros):
    """True if every name in the expression is a constant one: literals, const globals, constructors and the built-in
    functions above, and macros that are made of those."""
    prev = None
    for t in expr:
        w = t[0]
        if (w[0].isalpha() or w[0] == "_") and prev != ".":
            if not (w in _TYPES or w in _CONST_FUNCS or w in ("true", "false") or w in consts or macros.get(w) is True):
                return False
        prev = w
    return True


def _macro(line, consts, macros):
    """Note a #define: whether its value is a constant one (True) or not (False)."""
    m = re.match(r"[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)(\([^)]*\))?(.*)", line)
    if not m:
        return
    params = set(re.findall(r"[A-Za-z_]\w*", m.group(2) or ""))
    body = [(t,) for t in re.findall(r"[A-Za-z_]\w*|\S", strip_comments(m.group(3)))]
    if any(t[0] in _IO_WORDS for t in body):       # a macro that hides const, uniform and the like: not followed
        raise _Unsure()
    macros[m.group(1)] = _constant([t for t in body if t[0] not in params], consts, macros)
    return m.group(1)


def correct(source, log=None):
    """(text, [what was corrected, in plain words]) for an ISF file's text that parse() has taken. With nothing to
    correct, or anything the rewrite cannot be sure of, it is (source, []): the text exactly as it came. A fault in
    the rewrite itself never costs the upload: the file is then taken as it came, and `log` is told."""
    if not isinstance(source, str):
        return source, []
    try:
        return _correct(source)
    except (_Unsure, ShaderError):
        return source, []
    except Exception as e:          # a fault of this code, never of the file: say so, and keep the file as it came
        if log:
            log("nxlx-web: the correction of a shader file failed (%s: %s); the file is kept as it came" % (type(e).__name__, e))
        return source, []


def _correct(source):
    text = source.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    start = find_header(text)
    base = text.find("*/", start + 2) + 2
    body = text[base:]
    toks = _lex(body)
    consts, macros, moved, late = set(), {}, [], set()
    cond, main_open, i, n = 0, None, 0, len(toks)
    stmt, stmt_cond, stmt_pp = [], 0, False
    while i < n:
        t = toks[i]
        if t[3] is not None:            # a directive (a # that is not first on its line is a plain token)
            d = re.match(r"[ \t]*#[ \t]*(\w*)", t[3]).group(1)
            if d in ("if", "ifdef", "ifndef"):
                cond += 1
            elif d == "endif":
                cond -= 1
            elif d == "undef":
                raise _Unsure()
            elif d == "define":
                named = _macro(t[3], consts, macros)
                if moved and named:
                    late.add(named)         # a macro made after a moved value could change what that text means
            if stmt:
                stmt_pp = True
            i += 1
            continue
        if not stmt:
            stmt_cond, stmt_pp = cond, False
        if t[0] == "{":
            words = [s[0] for s in stmt]
            if "struct" in words:           # a struct's members: skipped, the statement goes on to its ;
                depth = 0
                while True:
                    depth += {"{": 1, "}": -1}.get(toks[i][0], 0)
                    i += 1
                    if depth == 0:
                        break
                stmt.append(("struct-body", t[1], toks[i - 1][2], None))
                continue
            if words[:3] == ["void", "main", "("] and words[-1] == ")" and words[3:-1] in ([], ["void"]):
                if main_open is not None or cond != 0:     # a main under a condition may not be the one compiled
                    raise _Unsure()
                main_open = t
            depth = 0
            while True:                     # a function's body
                depth += {"{": 1, "}": -1}.get(toks[i][0], 0)
                i += 1
                if depth == 0:
                    break
            stmt = []
            continue
        if t[0] != ";":
            stmt.append(t)
            i += 1
            continue
        i += 1
        s, stmt = stmt, []
        words = [x[0] for x in s]
        if not words or words[0] == "precision":
            continue
        has_init = any(p and any(x[0] == "=" for x in p) for p in _split_top(s))
        if "const" in words:                # its names are constants for the values after it
            for p in _split_top(s):
                eq = next((k for k, x in enumerate(p) if x[0] == "="), len(p))
                names = [x[0] for x in p[:eq] if x[0][0].isalpha() or x[0][0] == "_"]
                if names:
                    consts.add(names[-1])
            continue
        if not has_init:
            continue
        found = _declarators(s, macros)
        if found is None:
            raise _Unsure()             # a shape this rewrite does not know, with a value: not touched
        for name, eq_tok, expr in found:
            if _constant(expr, consts, macros):
                continue
            if stmt_cond or stmt_pp or main_open is not None or "struct-body" in words:
                raise _Unsure()
            moved.append((name, eq_tok[1], expr[-1][2]))
    if not moved:
        return source, []
    if main_open is None or cond != 0:
        raise _Unsure()
    for name, a, b in moved:
        if late & ({name} | set(re.findall(r"[A-Za-z_]\w*", strip_comments(body[a + 1:b])))):
            raise _Unsure()
    sets = " ".join("%s = %s;" % (name, _flat(body[a + 1:b])) for name, a, b in moved)
    out, last = [], 0
    for name, a, b in moved:
        out.append(body[last:a].rstrip(" \t"))
        out.append("\n" * body.count("\n", a, b))
        last = b
    cut = main_open[2]
    out.append(body[last:cut])
    out.append(" " + sets)
    out.append(body[cut:])
    fixed = text[:base] + "".join(out)
    k = len(moved)
    said = "%d %s set outside main now set at the start of main" % (k, "value" if k == 1 else "values")
    return fixed, [said]


def _declarators(s, macros=()):
    """[(name, "=" token, value tokens)] of a global declaration "qualifiers type name[...] = value, name = value, ...",
    or None if the statement has another shape."""
    parts = _split_top(s)
    first = parts[0]
    k = 0
    while k < len(first) and first[k][0] in _QUALIFIERS:
        k += 1
    if k >= len(first) or not (first[k][0][0].isalpha() or first[k][0][0] == "_") or first[k][0] in _IO_WORDS:
        return None
    if any(t[0] in macros for t in first[:k + 1]):     # a type or qualifier made by a macro: not read through
        return None
    k += 1
    if k < len(first) and first[k][0] == "[":           # float[3] a = ...
        j = next((j for j in range(k, len(first)) if first[j][0] == "]"), None)
        if j is None or j == k + 1:
            return None
        k = j + 1
    parts = [first[k:]] + parts[1:]
    out = []
    for p in parts:
        if not p or not (p[0][0][0].isalpha() or p[0][0][0] == "_") or p[0][0] in _IO_WORDS or p[0][0] in _TYPES:
            return None
        name, j = p[0][0], 1
        if j < len(p) and p[j][0] == "[":
            close = next((c for c in range(j, len(p)) if p[c][0] == "]"), None)
            if close is None or close == j + 1:         # an array of no stated size cannot be declared without its value
                return None
            j = close + 1
        if j == len(p):
            continue
        if p[j][0] != "=" or j + 1 == len(p):
            return None
        out.append((name, p[j], p[j + 1:]))
    return out


def translate(parsed, size, values=None, hue=0.0, offset=0.0, desc="nxlx shader", today=None, speed=1.0, gain=1.0, anchor=None):
    """The mpv user shader for a parsed ISF generator, drawn at `size` (width, height). `values` replaces the inputs'
    defaults, `hue` (degrees) shifts the palette, `gain` trims the brightness, `speed` is how fast TIME runs.
    TIME is `offset` plus `speed` times the seconds since `anchor`, a frame number of the carrier (see carrier_url);
    with no anchor it is counted from mpv's own `frame` number, as the first version did."""
    if parsed.get("kind", GENERATOR) != GENERATOR:
        raise ShaderError("this is a filter of the playing picture, not a generator: it is put on under Effects")
    width, height = int(size[0]), int(size[1])
    if not (16 <= width <= 4096 and 16 <= height <= 4096):
        raise ShaderError("bad drawing size")
    if not re.fullmatch(r"[a-z0-9 ]{1,40}", desc):
        raise ShaderError("bad description")
    values = clean_values(parsed, values)
    hue, offset = _num(hue, "hue", 360.0), _num(offset, "offset", 1e9)
    speed, gain = _num(speed, "speed", SPEED_MAX), _num(gain, "brightness", GAIN_MAX)
    if speed < SPEED_MIN or gain < GAIN_MIN:
        raise ShaderError("speed and brightness cannot be below 0")
    if anchor is not None and (isinstance(anchor, bool) or not isinstance(anchor, int) or not 0 <= anchor < FRAME_WRAP):
        raise ShaderError("bad anchor")
    t = time.localtime() if today is None else today
    lines = ["// nxlx.mastercontrol shader source (generated; do not edit)",
             "//!HOOK NATIVE", "//!BIND HOOKED", "//!WIDTH %d" % width, "//!HEIGHT %d" % height, "//!DESC %s" % desc, "",
             # The name again, inside the code: mpv remembers a shader text it could not compile and says nothing the
             # second time (seen in CI: the same broken shader was "taken" on a second try). A text that differs is
             # compiled, and complained about, afresh.
             "// %s" % desc,
             "#if defined(GL_ES) && (__VERSION__ >= 300 || defined(GL_FRAGMENT_PRECISION_HIGH))",
             "precision highp float;", "precision highp int;", "#define MCTL_HP highp",
             "#else", "#define MCTL_HP", "#endif",
             "#define RENDERSIZE vec2(%s, %s)" % (_f(width), _f(height)),
             "#define TIME mctl_time",
             "#define TIMEDELTA %s" % _f(1.0 / CARRIER_FPS),
             "#define FRAMEINDEX frame",
             "#define PASSINDEX 0",
             "#define DATE vec4(%s, %s, %s, %s)" % (_f(t.tm_year), _f(t.tm_mon), _f(t.tm_mday), _f(t.tm_hour * 3600 + t.tm_min * 60 + t.tm_sec)),
             "#define isf_FragNormCoord mctl_norm",
             "#define vv_FragNormCoord mctl_norm",
             "MCTL_HP float mctl_time;", "vec2 mctl_norm;", "vec4 mctl_coord;", "vec4 mctl_color;"]
    lines += input_lines(parsed, values)
    # The file's own line numbers, for what the compiler says. "#line n" makes the next line n on OpenGL ES and from
    # GLSL 3.30 on. Before that it makes it n + 1 (the GLSL 1.40 specification, 3.3: "as if it is compiling at line
    # number line+1"; 3.30 says "line number line"), and GLSL 1.40 is what mpv makes on a Raspberry Pi 4, where a
    # refused generator named a line one too high. The same lines as in an effect's text (effects._block).
    lines += ["#if defined(GL_ES) || __VERSION__ >= 330", "#define MCTL_LINE %d" % parsed["line"], "#else",
              "#define MCTL_LINE %d" % max(0, parsed["line"] - 1), "#endif",
              "#line MCTL_LINE", parsed["code"], "",
              "vec4 hook() {"]
    if anchor is None:
        # frame = hi * 512 + lo, in whole numbers small enough for 16 bits; hi starts again after 8192 (38.8 hours)
        lines += ["    int mctl_hi = frame / 512;",
                  "    int mctl_lo = frame - mctl_hi * 512;",
                  "    mctl_hi = mctl_hi - (mctl_hi / 8192) * 8192;"]
    else:
        # The carrier's frame number, read from its colour (flat, so any place will do), as hi * 512 + lo again;
        # then the frames since the anchor, which stay right when the three bytes start again from 0.
        lines += ["    MCTL_HP vec3 mctl_px = floor(HOOKED_tex(vec2(0.5, 0.5)).rgb * 255.0 + 0.5);",
                  "    int mctl_g = int(mctl_px.g);",
                  "    int mctl_lo = int(mctl_px.r) + 256 * (mctl_g - (mctl_g / 2) * 2) - %d;" % (anchor % 512),
                  "    int mctl_hi = mctl_g / 2 + 128 * int(mctl_px.b) - %d;" % (anchor // 512),
                  "    if (mctl_lo < 0) { mctl_lo += 512; mctl_hi -= 1; }",
                  "    if (mctl_hi < 0) { mctl_hi += 32768; }"]
    lines += ["    MCTL_HP float mctl_k = 512.0;",
              "    mctl_time = (float(mctl_hi) * mctl_k + float(mctl_lo)) / %s%s + %s;" % (
                  _f(CARRIER_FPS), "" if speed == 1.0 else " * %s" % _f(speed), _f(offset, 10)),
              "    mctl_norm = vec2(HOOKED_pos.x, 1.0 - HOOKED_pos.y);",
              "    mctl_coord = vec4(mctl_norm * RENDERSIZE, 0.0, 1.0);",
              "    mctl_color = vec4(0.0, 0.0, 0.0, 1.0);",
              "    mctl_main();",
              "    vec3 c = clamp(mctl_color.rgb, 0.0, 1.0) * clamp(mctl_color.a, 0.0, 1.0);"]
    if hue:
        h = hue_matrix(hue)
        lines.append("    c = clamp(mat3(%s) * c, 0.0, 1.0);" % ", ".join(_f(h[r * 3 + col]) for col in range(3) for r in range(3)))
    if gain != 1.0:
        lines.append("    c = clamp(c * %s, 0.0, 1.0);" % _f(gain))
    # half a step of noise against bands in slow gradients: a fine diagonal pattern from the pixel's own position
    lines += ["    c += (fract(mctl_coord.x * 0.6113 + mctl_coord.y * 0.3791) - 0.5) / 255.0;",
              "    return vec4(c, 1.0);",
              "}", ""]
    return "\n".join(lines)


# ---- the New renderer's own programs (D106) --------------------------------------------------------------------------
# mctl-render runs a generator or an effect itself, with its inputs as uniforms that are set while it plays: a value
# that moves is never compiled again. The file it reads is not an mpv user shader but a "program file" (render/src/fx.c
# says what it takes): the same checked code as translate() writes, the inputs with their first values, and the
# controls. Nothing of the ISF file but the code reaches it, and the code is the one parse() made.
PROGRAM_HEAD = "//!MCTL 1\n"
_NATIVE_TYPES = {"float": "float", "bool": "bool", "event": "bool", "long": "long", "color": "color", "point2D": "point2D"}


def native_value(i, v):
    """One input's value as the program file and mctl-shader set carry it (bool, int, float or a list of floats)."""
    if i["type"] in ("bool", "event"):
        return bool(v)
    if i["type"] == "long":
        return int(v)
    if i["type"] == "float":
        return float(v)
    return [float(c) for c in v]


def native_values(parsed, values):
    """{name in the code: value} for every input named in `values` (checked values), for mctl-shader set."""
    kinds = {i["name"]: i for i in parsed["inputs"]}
    return {ident(n): native_value(kinds[n], v) for n, v in values.items() if n in kinds}


def native_inputs(parsed, values):
    """The program file's INPUT lines: every input with the value given, else its DEFAULT."""
    out = []
    for i in parsed["inputs"]:
        v = native_value(i, values.get(i["name"], i["default"]))
        if isinstance(v, bool):
            text = "1" if v else "0"
        elif isinstance(v, int):
            text = "%d" % v
        elif isinstance(v, float):
            text = _f(v, 9)
        else:
            text = " ".join(_f(c, 9) for c in v)
        out.append("//!INPUT %s %s %s" % (_NATIVE_TYPES[i["type"]], ident(i["name"]), text))
    return out


def native_passes(parsed):
    """The program file's TARGET and PASS lines (D106 step c); none for a shader of one pass."""
    targets, plan = parsed.get("targets") or [], parsed.get("plan") or [None]
    if not targets and plan == [None]:
        return []
    lines = ["//!TARGET %s %d %d %s %s" % (t["name"], t["persistent"], t["float"], t["w"], t["h"]) for t in targets]
    return lines + ["//!PASS %s" % ("-" if k is None else k) for k in plan]


def translate_native(parsed, size, values=None, hue=0.0, offset=0.0, speed=1.0, gain=1.0):
    """The New renderer's program file for a parsed ISF generator drawn at `size`: the counterpart of translate(),
    with the values as first values of uniforms and TIME the renderer's own clock from `offset` at `speed`."""
    if parsed.get("kind", GENERATOR) != GENERATOR:
        raise ShaderError("this is a filter of the playing picture, not a generator: it is put on under Effects")
    width, height = int(size[0]), int(size[1])
    if not (16 <= width <= 4096 and 16 <= height <= 4096):
        raise ShaderError("bad drawing size")
    values = clean_values(parsed, values)
    hue, offset = _num(hue, "hue", 360.0), _num(offset, "offset", 1e9)
    speed, gain = _num(speed, "speed", SPEED_MAX), _num(gain, "brightness", GAIN_MAX)
    if speed < SPEED_MIN or gain < GAIN_MIN:
        raise ShaderError("speed and brightness cannot be below 0")
    lines = ["//!MCTL 1", "//!KIND generator", "//!SIZE %d %d" % (width, height), "//!LINE %d" % parsed["line"]]
    lines += native_passes(parsed)
    lines += native_inputs(parsed, values)
    lines += ["//!CONTROL speed %s" % _f(speed), "//!CONTROL hue %s" % _f(hue), "//!CONTROL gain %s" % _f(gain),
              "//!CONTROL offset %s" % _f(offset, 10), "//!CODE", parsed["code"], ""]
    return "\n".join(lines)


# What stands in on the New renderer when a generator is refused and there is none to go back to (BLACK, above).
BLACK_NATIVE = "\n".join(["//!MCTL 1", "//!KIND generator", "//!SIZE 16 16", "//!LINE 1", "//!CODE",
                          "void mctl_main() { mctl_color = vec4(0.0, 0.0, 0.0, 1.0); }", ""])


def player_native(player):
    """True when `player` runs programs of its own (the New renderer, D106). Asked once per player process."""
    ask = getattr(player, "native_shaders", None)
    try:
        return bool(ask()) if ask else False
    except Exception:
        return False


def native_send(parsed, values, held):
    """Every input's value for mctl-shader set: the value given or held down, else its DEFAULT (an event that is not
    held is let go). By the name the code knows it by."""
    merged = dict(values, **held)
    return native_values(parsed, {i["name"]: merged.get(i["name"], i["default"]) for i in parsed["inputs"]})


def is_program(path):
    """Whether the file at `path` is one of the New renderer's program files (and not an mpv user shader)."""
    try:
        with open(path, "rb") as f:
            return f.read(len(PROGRAM_HEAD)) == PROGRAM_HEAD.encode()
    except OSError:
        return False


# ---- the carrier -------------------------------------------------------------------------------------------------------
def usable(screen):
    """The screen's size as whole numbers, or 1920 x 1080 for one that is no size at all (a player without a window
    reports 0 x 0; dividing by it raised, and 0 x 5 gave a carrier of no width)."""
    try:
        sw, sh = int(screen[0]), int(screen[1])
    except (TypeError, ValueError, IndexError):
        return 1920, 1080
    return (sw, sh) if 16 <= sw <= 16384 and 16 <= sh <= 16384 else (1920, 1080)


def render_size(screen, height):
    """(width, height) the shader is drawn at: `height` lines (never more than the screen has) in the screen's shape."""
    sw, sh = usable(screen)
    h = max(16, min(int(height), sh, 1080))
    w = max(16, min(1920, int(round(h * sw / float(sh) / 2.0)) * 2))
    return w, h


def upload_thumb(thumbs, path, beside=True):
    """What an upload's answer says of its picture (D181): {"thumb": "made" | "making"} or, for a shader while the
    screen shows something where an upload's picture waits for that (not a panel upload on a `beside_play` board,
    not `always`), {"thumb": "pending", "thumb_when": "not playing"}; a plain "pending" where only memory holds it;
    {} when no picture is made of it. `beside` is False for a USB copy: it keeps the quiet-screen rule."""
    try:
        state = thumbs.upload(path, beside=beside)
    except Exception as e:                  # the file is stored whatever happens to its picture
        print("nxlx-web: an upload's picture: %s" % e)
        return {}
    if state is None:
        return {}
    out = {"thumb": state}
    beside_here = beside and getattr(thumbs, "beside_play", False)
    if state == "pending" and not beside_here and not getattr(thumbs, "always", False):
        out["thumb_when"] = "not playing"
    return out


def carrier_url(screen, counter=True):
    """The blank picture the shader is drawn over: RGB, 30 frames a second, in the screen's exact shape and as small
    as that shape allows (the shader sets its own size, so the carrier costs next to nothing). With `counter` each
    frame's colour is its own number (nobody sees it: the shader draws in its place), otherwise it is black. Built
    from whole numbers only; it is the same kind of address as the test pattern, which the hardened player already
    plays."""
    sw, sh = usable(screen)
    g = math.gcd(sw, sh)
    aw, ah = sw // g, sh // g
    m = max(1, -(-36 // ah))
    return "av://lavfi:color=c=black:size=%dx%d:rate=%d,%sformat=rgb0" % (aw * m, ah * m, CARRIER_FPS, _COUNTER if counter else "")


def is_carrier(path):
    return isinstance(path, str) and bool(CARRIER.fullmatch(path))


# ---- listening to the player's own error log -----------------------------------------------------------------------------
class LogTap:
    """A second connection to the player that receives its error messages (request_log_messages). The one-shot
    connections of player.Ipc cannot: messages arrive as events on the connection that asked for them."""

    def __init__(self, socket_path, level="error"):
        self._buf = b""
        self._s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self._s.settimeout(2.0)
            self._s.connect(socket_path)
            self._s.sendall(json.dumps({"command": ["request_log_messages", level]}).encode() + b"\n")
        except OSError:
            self._s.close()
            raise

    def drain(self, seconds):
        """[(prefix, level, text)] received within `seconds`."""
        out = []
        end = time.monotonic() + seconds
        while True:
            left = end - time.monotonic()
            if left <= 0:
                break
            self._s.settimeout(left)
            try:
                chunk = self._s.recv(65536)
            except socket.timeout:
                break
            except OSError:
                break
            if not chunk:
                break
            self._buf += chunk
            if len(self._buf) > 4 * 1024 * 1024:
                self._buf = b""
            while b"\n" in self._buf:
                line, self._buf = self._buf.split(b"\n", 1)
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                if isinstance(m, dict) and m.get("event") == "log-message":
                    out.append((str(m.get("prefix", "")), str(m.get("level", "")), str(m.get("text", "")).rstrip()))
        return out

    def close(self):
        try:
            self._s.close()
        except OSError:
            pass


_COMPILER_LINE = re.compile(r"^(?:(ERROR|WARNING): )?\d+:(\d+)(?:\(\d+\))?: (?:(error|warning): )?(.*)$", re.I)
_SOURCE_LINE = re.compile(r"^\[\s*\d+\]( |$)")                 # mpv prints the shader it could not compile, numbered
_INTERNAL = re.compile(r"\bmctl_\w*|\bMCTL_\w*|\bHOOKED\w*|//!|^\s*#|[;{}]\s*$")


def shader_errors(lines):
    """What the player said about a shader it refused, as one short message, or "" if it said nothing of the kind.
    mpv prints the whole shader and then the GPU compiler's log, all at error level, from its video output. Only the
    compiler's errors are passed on: its warnings are left out (a refused shader's log also carries warnings about
    this translator's own mctl_ names, which mean nothing to the person), and so is every line of the shader text."""
    mine = [t for p, level, t in lines if level in ("error", "fatal") and p.startswith("vo/") and not _SOURCE_LINE.match(t)]
    if not any(re.search(r"shader|compile|link log|Unrecognized command|hook", t, re.I) for t in mine):
        return ""
    said, warned = [], []
    for t in mine:
        m = _COMPILER_LINE.match(t.strip())
        if m:
            warning = "warning" in ((m.group(1) or "") + (m.group(3) or "")).lower()
            if warning and _INTERNAL.search(m.group(4)):
                continue
            (warned if warning else said).append("line %s: %s" % (m.group(2), m.group(4)))
    if not said:
        # No compiler line was understood. Pass on what reads like a message, never a line of the generated shader.
        said = warned or [t.strip() for t in mine if t.strip() and not _INTERNAL.search(t)
                          and not re.search(r"shader source:|compile log|link log", t)]
    return "; ".join(said[:4])[:500] or "the GPU refused the shader"


_DUMP = re.compile(r"shader source:\s*$")
_NAMED = re.compile(r"^\[\s*\d+\] // (nxlx (?:shader|effect) \d+ \d+)\s*$")


def about(lines, desc, strict=False):
    """Of the player's log, what is not about another shader than `desc`; with `strict`, only what names `desc`. A generator and an effect can be in the
    player together (D74), each looked at by its own engine under its own lock, and both listen to the one log: a
    refused generator of a Vibes step must not be taken for a refusal of the effect whose text went to the player
    in the same moment, nor the other way round. The player prints a refused shader's whole text before the
    compiler's log, and every text of ours carries its name in a comment (see translate): a stretch of the log from
    one "shader source:" to the next that names another shader is left out. A stretch that names none is kept
    while this shader is the only one of the two in the player (a player that prints no text is heard as before).
    While both are in the player (`strict`) it is left out: a listener that began in the middle of the other
    shader's text, after its name, hears numbered lines and a complaint with no name, and must not take them for
    its own. One's own text is always heard whole, since the listener is there before the text is sent."""
    out, part, owner = [], [], None
    mine = lambda: owner == desc or (owner is None and not strict)
    for row in lines:
        text = str(row[2])
        if _DUMP.search(text):
            if mine():
                out += part
            part, owner = [], None
        if owner is None:
            m = _NAMED.match(text.strip())
            owner = m.group(1) if m else None
        part.append(row)
    return out + (part if mine() else [])


# ---- the engine ----------------------------------------------------------------------------------------------------------
def default_config():
    return {"dwell": DWELL_DEFAULT, "vary": True, "height": DEFAULT_HEIGHT, "disabled": []}


class FadeRefused(Exception):
    """The renderer's GPU refused a program that was to fade in (the words are the message); the screen is unchanged."""


class Engine:
    LOCK = "shaders.engine"        # the place of this engine's lock among the locks (mctl/locks.py)
    """The library of shaders and the one that is on screen. Everything the player reads is written to its runtime
    folder under a fresh name; a shader the GPU refuses is replaced by the one before it, or by black."""
    KIND = GENERATOR            # what its files are read as (effects.py keeps a library of filters the same way)
    STEM = "shader"             # the generated texts are <STEM>-<pid>-<n>.glsl in the panel's runtime folder

    def __init__(self, api, log=print, clock=time.monotonic, tap=LogTap):
        self.api = api
        self.log = log
        self._clock = clock
        self._tap = tap
        self.dir = os.path.join(os.path.dirname(api.settings.path), "shaders")
        # What an upload cut off by a power cut left (D70). Nothing is uploading yet: this is the panel starting.
        paths.remove_leftovers(self.dir, UPLOAD_TEMP)
        self.bundled_dir = BUNDLED_DIR
        self._lock = locks.make(self.LOCK, reentrant=True)      # one change at a time; its place: mctl/locks.py
        self._serial = 0
        self._cache = {}                        # path -> (mtime, size, parsed or ShaderError)
        self._drive_checked = {}                # path of a media drive shader -> ((mtime, size), refusal or None)
        self._checked = set()                   # (source hash, shape of the values) the GPU has taken
        # what is on: {"id", "values", "hue", "offset", "controls", "anchor", "path", "carrier", "epoch", "desc",
        # "checked", "digest", "size", "preset"}
        self.playing = None
        self.error = None                       # {"id", "message", "at"}: the last shader that was refused

    # -- settings --
    def enabled(self):
        return self.api.registry.enabled("shaders")

    def config(self):
        """The module's settings, with defaults for anything missing or wrong (the settings file has no entry until
        something is changed, so no settings migration is needed)."""
        saved = self.api.settings.data.get("shaders")
        cfg = default_config()
        if isinstance(saved, dict):
            d = saved.get("dwell")
            if isinstance(d, (int, float)) and not isinstance(d, bool) and DWELL_MIN <= d <= DWELL_MAX:
                cfg["dwell"] = int(d)
            if isinstance(saved.get("vary"), bool):
                cfg["vary"] = saved["vary"]
            if saved.get("height") in HEIGHTS:
                cfg["height"] = saved["height"]
            if isinstance(saved.get("disabled"), list):
                cfg["disabled"] = [n for n in saved["disabled"] if isinstance(n, str) and FILE.fullmatch(n)][:MAX_UPLOADS + 64]
            if isinstance(saved.get("included"), list):         # shaders that are out of Vibes by default and were put in
                cfg["included"] = [n for n in saved["included"] if isinstance(n, str) and FILE.fullmatch(n)][:MAX_UPLOADS + 64]
        return cfg

    def height_for(self, sid, cfg=None, table=False):
        """The lines `sid` is drawn at: the box's one height (shaderlive gives each shader its own under Automatic)."""
        return (cfg or self.config())["height"]

    def _save(self, cfg):
        with self.api.settings.lock:
            self.api.settings.data["shaders"] = cfg
            self.api.settings.save()

    # -- the library --
    def _names(self, folder):
        try:
            names = os.listdir(folder)
        except OSError:
            return []
        return sorted((n for n in names if FILE.fullmatch(n) and valid_name(n)), key=str.lower)

    def packs(self):
        """[(pack name, folder)] of the bundled shaders: the project's own first, then each pack folder by name."""
        out = [(PACK_OWN, self.bundled_dir)]
        try:
            names = sorted(os.listdir(self.bundled_dir))
        except OSError:
            names = []
        for n in names:                     # folders are picked out first and counted after: the project's own files,
            folder = os.path.join(self.bundled_dir, n)      # however many, can never push a pack off the list
            if PACK.fullmatch(n) and n not in (PACK_OWN, PACK_UPLOADS) and os.path.isdir(folder) and not os.path.islink(folder):
                out.append((n, folder))
                if len(out) > MAX_PACKS:
                    break
        return out

    def _bundled(self, name):
        """(path, pack) of a bundled shader by its file name, or None. A name is looked for in the project's own
        folder first, so no pack can stand in for one of the project's shaders."""
        for pack, folder in self.packs():
            path = os.path.join(folder, name)
            if os.path.isfile(path) and not os.path.islink(path):
                return path, pack
        return None

    def drive_dir(self):
        """The shaders folder of the media drive while the drive is in, else None. Only the generator library has one."""
        if self.KIND != GENERATOR:
            return None
        folder = getattr(self.api, "drive_folder", None)
        try:
            return folder("shaders") if folder is not None else None
        except OSError:
            return None

    def drive_error(self, path):
        """None when the shader file at `path` passes the checks of an import (the file reads as ISF and its text can be
        translated), else the reason it is refused. Remembered until the file changes."""
        try:
            st = os.stat(path)
            key = (st.st_mtime_ns, st.st_size)
            hit = self._drive_checked.get(path)
            if hit is not None and hit[0] == key:
                return hit[1]
            try:
                data = self._read(path)
                self.check_upload(data)
                message = None
            except ShaderError as e:
                message = str(e)
            except UnicodeDecodeError:
                message = "the file is not plain text"
            except Exception as e:      # one file that trips the parser must not take the whole list down
                message = "the file could not be checked (%s)" % type(e).__name__
        except OSError as e:
            return "cannot read the file: %s" % (e.strerror or e)
        if len(self._drive_checked) >= DRIVE_CHECK_CACHE:
            self._drive_checked.clear()
        self._drive_checked[path] = (key, message)
        return message

    def unplayable_reason(self, name):
        """None when a shader file of the media drive can be played by this name, else the reason it cannot: a name the
        library does not take, or the name of a bundled or uploaded shader (which plays instead, and so hides it)."""
        if not isinstance(name, str) or not FILE.fullmatch(name) or not valid_name(name):
            return "the name must use letters, digits, spaces or . _ - and end in .fs"
        if self._bundled(name):
            return "a bundled shader has this name and plays instead; rename this file"
        if self._hidden_upload(name):
            return "an uploaded shader has this name and plays instead; rename this file"
        return None

    @staticmethod
    def max_source():
        return MAX_SOURCE

    def _drive_path(self, name):
        """The path of a shader of the media drive by its file name, or None. A link is never followed."""
        folder = self.drive_dir()
        if folder is None:
            return None
        path = os.path.join(folder, name)
        return path if not os.path.islink(path) and os.path.isfile(path) else None

    def _hidden_upload(self, name):
        """The path of an uploaded file that has the name of a bundled shader (and so is never listed or played), or None."""
        path = os.path.join(self.dir, name)
        if os.path.islink(self.dir) or os.path.islink(path) or not os.path.isfile(path):
            return None
        return path

    def _path(self, sid):
        """(path, "bundled" or "uploaded") of a shader by its file name; never a path outside the known folders."""
        if not isinstance(sid, str) or not FILE.fullmatch(sid) or not valid_name(sid):
            raise ApiError(400, "invalid shader name")
        hit = self._bundled(sid)
        if hit:
            return hit[0], "bundled"
        path = os.path.join(self.dir, sid)
        if os.path.islink(self.dir) or os.path.islink(path) or not os.path.isfile(path):
            drive = self._drive_path(sid)
            if drive:
                return drive, "drive"
            raise ApiError(404, "no such shader")
        return path, "uploaded"

    def _read(self, path):
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "rb") as f:
            return f.read(MAX_SOURCE + 1)

    def _parsed(self, path, native=None):
        """(parsed, source bytes hash) of a file, remembered until the file changes. Raises ShaderError. `native`:
        whether the player runs programs (passes are taken then), as the caller asked it once for the whole play;
        None asks now (the review of #170: asked twice, a play could parse for one player and write for another)."""
        if native is None:
            native = bool(self.native())
        try:
            st = os.stat(path)
            hit = self._cache.get(path)
            # what a file is depends on the player too (passes on the New renderer only, D106 step c)
            if hit is None or hit[0] != (st.st_mtime_ns, st.st_size, native):
                data = self._read(path)
                try:
                    result = (self.read(data, native), hashlib.sha256(data).hexdigest())
                except ShaderError as e:
                    result = e
                except Exception as e:      # one file that trips the parser must not take the whole list down
                    result = ShaderError("the file could not be checked (%s)" % type(e).__name__)
                if len(self._cache) > 4 * MAX_UPLOADS:
                    self._cache.clear()
                hit = self._cache[path] = ((st.st_mtime_ns, st.st_size, native), result)
        except OSError as e:
            raise ShaderError("cannot read the file: %s" % (e.strerror or e))
        if isinstance(hit[1], ShaderError):
            raise hit[1]
        return hit[1]

    def library(self):
        """[{"id", "name", "source", "pack", "description", "credit", "cost", "categories", "vibes", "inputs", "error",
        "licence" ("non-commercial" or ""), "licence_text" and "source_url" (D183: from the file's own header)}],
        bundled first: the project's own, then each third-party pack, then the uploads. The project's shaders and uploads
        are in Vibes until they are taken out ("disabled"). Two kinds are in the library but not in Vibes until put in
        ("included"): a third-party pack's shaders, and the project's own of the category "Performance"."""
        cfg = self.config()
        disabled, included = set(cfg["disabled"]), set(cfg.get("included", ()))
        out = []
        folders = [(folder, "bundled", pack) for pack, folder in self.packs()]
        if not os.path.islink(self.dir):
            folders.append((self.dir, "uploaded", PACK_UPLOADS))
        drive = self.drive_dir()
        if drive is not None:
            folders.append((drive, "drive", PACK_DRIVE))        # after the others: a name they hold is theirs
        seen = set()
        for folder, source, pack in folders:
            for n in self._names(folder)[:MAX_UPLOADS + 64]:
                path = os.path.join(folder, n)
                if n in seen or os.path.islink(path) or not os.path.isfile(path):
                    continue
                seen.add(n)
                vibes = n in included if pack not in (PACK_OWN, PACK_UPLOADS) else n not in disabled
                item = {"id": n, "name": n[:-3], "source": source, "pack": pack, "vibes": vibes, "description": "", "credit": "",
                        "cost": "", "categories": [], "inputs": [], "error": None, "licence": "", "licence_text": "", "source_url": ""}
                if source == "bundled" and self._hidden_upload(n):
                    item["hides_upload"] = True     # an older upload of this name lies unused; delete by this id removes it
                try:
                    p = self._parsed(path)[0]
                    item.update(description=p["description"], credit=p["credit"], cost=p["cost"], categories=list(p["categories"]),
                                inputs=[dict(i) for i in p["inputs"]],
                                licence=p["licence"], licence_text=p["licence_text"], source_url=p["source_url"])
                    if pack == PACK_OWN and not default_in_vibes(p):
                        item["vibes"] = n in included
                except ShaderError as e:
                    item["error"] = str(e)
                    item["vibes"] = False
                out.append(item)
        return out

    def vibes_ids(self):
        """The shaders Vibes may pick from."""
        return [s["id"] for s in self.library() if s["vibes"] and not s["error"]]

    def _opt_in(self, sid):
        """True for a bundled shader that is out of Vibes until it is put in (see library)."""
        hit = self._bundled(sid)
        if not hit:
            return self._path(sid)[1] == "drive"      # a shader of the media drive is in Vibes only when put in
        if hit[1] != PACK_OWN:
            return True
        try:
            return not default_in_vibes(self._parsed(hit[0])[0])
        except ShaderError:
            return False

    # -- files for the player --
    def _write(self, text):
        rundir = self.api.player.rundir
        self._serial += 1
        name = os.path.join(rundir, "%s-%d-%d.glsl" % (self.STEM, os.getpid(), self._serial))
        tmp = name + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o640)
        try:
            with os.fdopen(fd, "w") as f:
                os.fchmod(f.fileno(), 0o640)
                f.write(text)
            os.replace(tmp, name)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        return name

    def _cleanup(self, keep):
        """Remove the generated files that are no longer in use (and those an earlier run of the service left)."""
        rundir = self.api.player.rundir
        try:
            names = os.listdir(rundir)
        except OSError:
            return
        for n in names:
            full = os.path.join(rundir, n)
            if re.fullmatch(r"%s-\d+-\d+\.glsl(\.tmp)?" % self.STEM, n) and full not in keep:
                try:
                    os.unlink(full)
                except OSError:
                    pass

    def tidy(self):
        """Remove generated shader texts nobody uses: called when the panel starts (an earlier panel process leaves
        its last text behind, and it stayed until the first play) and after Stop (the text of the shader that was on
        stayed until the next one). What the player has loaded is kept: the player outlives the panel, and it reads a
        text again when its video output starts anew. If the player runs and cannot say what it has loaded, nothing
        is removed. It never waits: the engine's lock is held while the GPU looks at a shader, and a Stop from a
        controller or the schedule must not wait for that; whoever holds the lock removes the leftovers itself when
        it is done (`_cleanup`)."""
        if not self._lock.acquire(blocking=False):
            return
        try:
            player = self.api.player
            if not getattr(player, "rundir", None):
                return                              # a player with no folder of its own has no texts either
            keep = set()
            on = self.on_screen()
            if on:
                keep.add(on["path"])
            if getattr(player, "source_shader", None):
                keep.add(player.source_shader)
            try:
                up = player.is_running()
            except Exception:
                up = True                           # not known: ask it
            if up:
                try:
                    loaded = player.ipc.request("get_property", "glsl-shaders")
                except Exception:
                    return
                if not isinstance(loaded, list):
                    return
                keep.update(p for p in loaded if isinstance(p, str))
            self._cleanup(keep)
        finally:
            self._lock.release()

    # -- the player --
    is_carrier = staticmethod(is_carrier)

    def screen(self):
        try:
            size = self.api.player.osd_size()
        except Exception:
            size = None
        return tuple(size) if size else (1920, 1080)

    def frame_now(self, carrier):
        """The number of the carrier frame the player shows now (what a shader reads from the carrier's colour), or 0
        when `carrier` is not what plays (a carrier that starts counts from 0) or the player cannot say."""
        try:
            ipc = self.api.player.ipc
            if ipc.request("get_property", "path") != carrier:
                return 0
            t = ipc.request("get_property", "time-pos")
        except Exception:
            return 0
        if isinstance(t, bool) or not isinstance(t, (int, float)) or not 0 <= t < 1e9:
            return 0
        return int(round(t * CARRIER_FPS)) % FRAME_WRAP

    def native(self):
        """True when the player runs programs of its own (the New renderer, D106): a generator is then its program
        file, with values that move without a new text. Asked of the player once per process."""
        return player_native(self.api.player)

    def compose(self, parsed, size, state, desc, native=False):
        """The player's text for a shader in this state: {"values", "hue", "offset", "controls", "anchor"} (and any
        events that are held down, in "held"). With `native`, the New renderer's program file (D106)."""
        c = state["controls"]
        if native:
            return translate_native(parsed, size, dict(state["values"], **state.get("held", {})), turn(state["hue"], c["hue"]),
                                    state["offset"], speed=c["speed"], gain=c["brightness"])
        return translate(parsed, size, dict(state["values"], **state.get("held", {})), turn(state["hue"], c["hue"]), state["offset"],
                         desc, speed=c["speed"], gain=c["brightness"], anchor=state["anchor"])

    def _gpu_output(self):
        """True when the player draws with its GPU output, where a shader is compiled (not the null output of tests)."""
        try:
            return str(self.api.player.ipc.request("get_property", "current-vo")).startswith("gpu")
        except Exception:
            return False

    def _passes(self):
        try:
            p = self.api.player.ipc.request("get_property", "vo-passes")
        except Exception:
            return []
        return [x for key in ("fresh", "redraw") for x in ((p or {}).get(key) or []) if isinstance(x, dict)]

    def _fresh(self, desc):
        """The passes mpv drew for the newest frame that belong to the shader called `desc` (and to no other: "shader
        7 1" is not "shader 7 12"). The redraw list is left out: it can still hold the shader before this one."""
        try:
            p = self.api.player.ipc.request("get_property", "vo-passes")
        except Exception:
            return []
        mine = re.compile(re.escape(desc) + r"(?![0-9])")
        return [x for x in ((p or {}).get("fresh") or []) if isinstance(x, dict) and mine.search(str(x.get("desc", "")))]

    def _frozen(self):
        """True when the clip is paused (the player is asked; a player that cannot say is not taken for frozen)."""
        try:
            return self.api.player.ipc.request("get_property", "pause") is True
        except Exception:
            return False

    def _watch(self, tap, desc):
        """Wait until the player has drawn a frame with the shader called `desc` or has complained.
        ("ok" | "refused" | "unknown", message)."""
        lines, drawn, listed, settle = [], False, None, 0.2
        player = self.api.player       # a generator and an effect together: only what names this shader is its own (see about)
        both = bool(getattr(player, "source_shader", None) and getattr(player, "effect_shader", None))
        deadline = self._clock() + VERIFY_SECONDS
        while self._clock() < deadline and not drawn:
            lines += tap.drain(0.1)
            if shader_errors(about(lines, desc, both)):
                break
            named = re.compile(re.escape(desc) + r"(?![0-9])")
            mine = [x for x in self._passes() if named.search(str(x.get("desc", "")))]
            # A refused shader is listed too, with no time against it (seen in CI): only a pass that took time was
            # drawn. A GPU that reports no times at all gives "unknown" after a second, never "ok".
            drawn = any(isinstance(x.get(k), (int, float)) and x[k] > 0 for x in mine for k in ("avg", "last"))
            if mine and not drawn:
                if self._frozen():
                    # mpv reads no pass time over a frozen clip (seen on a real mpv: the pass is listed with no time
                    # however often the picture is drawn), and the player has drawn it once already (Player.redraw_paused).
                    # Waiting a second for a time that cannot come only holds the request; half a second is kept for a
                    # refusal still on its way to the log. The answer is "unknown", as for a GPU that reports no times.
                    settle = 0.5
                    break
                listed = self._clock() if listed is None else listed
                if self._clock() - listed >= 1.0:
                    break
        lines += tap.drain(settle)
        message = shader_errors(about(lines, desc, both))
        if message:
            return "refused", message
        return ("ok" if drawn else "unknown"), ""

    def on_screen(self):
        """The shader that is on the screen now, or None: the player must still be playing the carrier it was given (on
        the New renderer, which loads no carrier, its stand-in name: Player.path_now)."""
        p = self.playing            # read once; nothing is written here (it runs from every status poll, unlocked)
        if p is None:
            return None
        player = self.api.player
        try:
            now = getattr(player, "path_now", None)
            if player.source_epoch != p["epoch"] or (now() if now else player.ipc.request("get_property", "path")) != p["carrier"]:
                return None
        except Exception:
            return None
        return p

    NOW = object()          # for `mark`: the level's mark is taken when the shader is shown, not handed in

    def show(self, sid, values=None, hue=0.0, offset=0.0, epoch=None, cut=True, controls=None, preset=None, mark=NOW, alive=None, native=None):
        """Put a shader on the screen (see _show). A level put to 0 for a fade from black (D173) that was not followed by
        the shader's own level (the GPU refused it, something newer took the screen, an error) goes back here."""
        dark = {}
        try:
            return self._show(sid, values, hue, offset, epoch, cut, controls, preset, mark, alive, native, dark)
        finally:
            if dark.get("token") is not None and not dark.get("lit"):
                back = getattr(self.api, "_level_back", None)
                if back is not None:
                    back(dark["token"])

    def _show(self, sid, values, hue, offset, epoch, cut, controls, preset, mark, alive, native, dark):
        """Put a shader on the screen. With `epoch`, only if nothing else was played since (None is returned then).
        `cut` (a preview from the panel) sets the picture's opacity like any other play; a rotation that fades by
        itself passes False. `controls` are speed, hue and brightness (see clean_controls); `preset` is only the
        name to remember for the values. `mark` is the level's mark (Api._level_mark) of the moment this was asked
        for, when that was earlier than now: a tap that was queued for the worker hands in the mark of the tap, so
        that a Fade out pressed between the tap and the showing stands. `alive` is asked under the player's lock just
        before the screen is taken: False and it is not taken (None is returned, as for a stale epoch); the rotation
        hands in "am I still running", so a rotation that was ended while it composed its next shader does not put
        it on over the wish that ended it. Returns {"ok", "epoch", "id", "error"?}; ok
        False means the GPU refused it and the screen shows the shader before it, or black."""
        if not self.enabled():
            raise ApiError(409, "turn on the Shaders and Vibes module in System first")
        path, where = self._path(sid)
        if where == "drive":                    # a shader of the media drive passes the import's checks before it is played
            refused = self.drive_error(path)
            if refused:
                raise ShaderError(refused)
        native = bool(self.native()) if native is None else bool(native)    # a caller that parsed already hands in its answer
        with self._lock:
            try:
                parsed, digest = self._parsed(path, native)
                cfg = self.config()
                size = render_size(self.screen(), self.height_for(sid, cfg))
                carrier = carrier_url(self.screen(), cfg.get("clock", CLOCKS[0]) == "carrier")
                desc = "nxlx shader %d %d" % (os.getpid(), self._serial + 1)      # mpv outlives this service: no two alike
                clean = clean_values(parsed, values)
                events = {i["name"] for i in parsed["inputs"] if i["type"] == "event"}
                state = {"values": {n: v for n, v in clean.items() if n not in events},        # an event is never kept
                         "held": {n: True for n in clean if n in events and clean[n]},
                         "hue": _num(hue, "hue", 360.0), "offset": _num(offset, "offset", 1e9), "controls": self.limit(parsed, clean_controls(controls)),
                         # on the New renderer TIME is its own clock (D106): no anchor in the carrier's frames
                         "anchor": self.frame_now(carrier) if cfg.get("clock", CLOCKS[0]) == "carrier" and not native else None}
                text = self.compose(parsed, size, state, desc, native)
                clean, key = state["values"], (digest, shape_of(parsed, clean))
            except ShaderError as e:
                raise ApiError(422, "%s: %s" % (sid, e))
            player = self.api.player
            before = self.on_screen()
            kept = None                 # the GPU's words, if the renderer refused a program that was to fade in
            fade = self._fade_for(before, sid, cut, native)
            # Nothing on the screen and a timed transition chosen: the shader comes up from black over the Mix's
            # duration (D173), where it had popped in. Only a shader chosen by hand or by a pad (`cut`); Vibes keeps its dip.
            # A shader of this engine on the screen (the same one again, from the sliders) is not an empty screen: no
            # question of the player then.
            starter = getattr(self.api, "_black_start", None) if (cut and fade is None and before is None) else None
            try:
                black = starter() if starter else None
            except Exception:
                black = None
            try:
                out = self._write(text)
            except OSError as e:
                raise ApiError(500, "could not write the shader: %s" % (e.strerror or e))
            tap = None
            if key not in self._checked and self._gpu_output() and not native:
                try:
                    tap = self._tap(player.socket_path)
                except OSError:
                    tap = None
            try:
                # The fader is not taken here: it is taken when the generator is on the screen and its level is
                # set, at the end (Api._show_level). Taken here, a generator the GPU then refused had stopped a
                # fade for nothing, and a clip's dip that it overtook stayed at the level it had reached.
                marker = getattr(self.api, "_level_mark", None)
                level_mark = (marker() if marker else None) if mark is Engine.NOW else mark
                ending = getattr(self.api, "transitions", None)
                try:
                    # One step under the player's lock: the generator takes the screen, and with that it is the
                    # newest wish. A clip's transition does not go on over it, and a clip that was still on its way
                    # (its still being taken) looks under this same lock and does not load over it (Api.play).
                    with (getattr(player, "_lock", None) or locks.make("player")):
                        try:
                            if black is not None and not (alive is not None and not alive()):
                                dark["token"] = self.api._darken(level_mark)
                            new = None if (alive is not None and not alive()) else \
                                self._take_screen(player, out, carrier, epoch, fade)
                        except FadeRefused as e:
                            new, kept = None, str(e)
                        if new is not None:
                            self._made(new)         # at once, before the GPU's look: see LiveEngine.play_job
                            if alive is not None and not alive():
                                # ended between the look at `alive` and the taking of the screen: whoever ended
                                # it may have read the epoch before this move. Noted in the same step as the move.
                                self.adopt(epoch, new)
                        if new is not None and ending is not None:
                            ending.end("a generator", newer=True)
                    # An effect that is on stays on, over the generator (D74): nothing of it is touched here.
                except PlayerError as e:
                    self._cleanup({before["path"]} if before else set())
                    raise ApiError(503, str(e))
                if kept is not None:
                    # A fade into the program was refused (D130): nothing changed on the screen, which still shows what it
                    # showed (a fade that was running has ended on its incoming side, which is what `before` already is).
                    self._cleanup({before["path"]} if before else set())
                    self.error = {"id": sid, "message": kept, "at": time.strftime("%Y-%m-%d %H:%M:%S")}
                    self.refused(sid, digest, kept)
                    self.log("nxlx-web: shader %s refused by the player: %s" % (sid, kept))
                    return {"ok": False, "epoch": player.source_epoch, "id": sid, "error": kept, "kept": True,
                            "showing": before["id"] if before else None}
                if new is None:                         # something else was played meanwhile: it keeps the screen
                    self._cleanup({before["path"]} if before else set())
                    return None
                if native:
                    # the New renderer answers the load itself, once it has built the program (D106)
                    verdict, message = player.native_verdict(out) or ("unknown", "")
                else:
                    verdict, message = self._watch(tap, desc) if tap else ("unknown", "")
            finally:
                if tap:
                    tap.close()
            if verdict == "refused":
                back = before if (before and before["carrier"] == carrier and os.path.exists(before["path"])
                                  and bool(before.get("native")) == native) else None
                keep = back["path"] if back else None
                try:
                    keep = keep or self._write(BLACK_NATIVE if native else BLACK)  # nothing to go back to: black, never the bare carrier
                    player.swap_source(keep, new)
                except (PlayerError, OSError):
                    pass
                self.playing = dict(back, epoch=new) if back else None
                self._cleanup({keep} if keep else set())
                self.error = {"id": sid, "message": message, "at": time.strftime("%Y-%m-%d %H:%M:%S")}
                self.refused(sid, digest, message)
                self.log("nxlx-web: shader %s refused by the player: %s" % (sid, message))
                return {"ok": False, "epoch": new, "id": sid, "error": message, "showing": back["id"] if back else None}
            if verdict == "ok":
                if len(self._checked) > 2048:
                    self._checked.clear()
                self._checked.add(key)
            if self.error and self.error["id"] == sid:
                self.error = None
            self.playing = {"id": sid, "values": clean, "hue": state["hue"], "offset": state["offset"], "controls": state["controls"],
                            "anchor": state["anchor"], "path": out, "carrier": carrier, "epoch": new, "desc": desc,
                            "digest": digest, "size": size, "preset": preset, "held": state["held"], "native": native,
                            "checked": True if (verdict == "ok" or key in self._checked) else None}
            self._cleanup({out})
            fx = getattr(self.api, "effects", None)
            if fx is not None and fx is not self and fx.on is not None:
                # An effect is on over what was there before (D74): its worker looks at the new picture now, not at
                # its next round up to a second away, so that the GPU's word about the effect over this picture is
                # listened for at once. Noted only: nothing of the effect is waited for here.
                fx.changer.keep(0)
            if cut:
                show = getattr(self.api, "_show_level", None)
                if show is not None:
                    # unless a wish for the level came while the GPU looked at it; after the operator's Fade out
                    # the shader comes up from black, as a clip does (it has no end and no blend: half the Mix's
                    # duration, the way a dip comes up)
                    dark["lit"] = True
                    token = dark.get("token")
                    show(level_mark if token is None else token, rise=True, black=black if token is not None else None)
                else:
                    self.api._apply_opacity(0 if self.api.mix["blackout"] else self.api.mix["opacity"])
            self.api._started_playing()
            return {"ok": True, "epoch": new, "id": sid}

    def _fade_for(self, before, sid, cut, native):
        """(seconds, style) of the fade a shader chosen by hand takes the screen with, or None for a cut (D130): on the New
        renderer, when a different picture is on the screen and the Mix has a transition (Api._shader_fade). The same
        shader shown again (a slider) is exchanged in place; a rotation (`cut` False) waits for the budget slice."""
        if not (cut and native) or (before is not None and before["id"] == sid):
            return None
        ask = getattr(self.api, "_shader_fade", None)
        try:
            return ask() if ask else None
        except Exception:
            return None

    def _take_screen(self, player, out, carrier, epoch, fade):
        """The player takes the program file `out` as the picture, by a fade where `fade` is given and the renderer does it,
        else a cut. Raises FadeRefused where the GPU refused the program in a fade. Under the player's lock."""
        spawn = getattr(self.api, "spawn", False)
        if fade is not None:
            try:
                return player.fade_to_program(out, fade[0], fade[1], epoch, spawn, standin=carrier)
            except PlayerError as e:
                verdict = player.native_verdict(out)
                if verdict and verdict[0] == "refused":
                    raise FadeRefused(verdict[1])
                if "the layer was ended" in str(e):
                    return None                 # a Stop or a newer play ended the build: it keeps the screen, as for a stale epoch
                self.log("nxlx-web: no %s into the shader on the new renderer, a cut instead: %s" % (fade[1], e))
        return player.play_source(out, carrier, epoch, spawn)

    def _made(self, epoch):
        """This call has just moved the player's epoch to `epoch` itself (see LiveEngine, whose queue goes by it)."""

    def adopt(self, before, after):
        """The rotation, on its way out, moved the player's epoch from `before` to `after` (see LiveEngine)."""

    def refused(self, sid, digest, message):
        """The GPU refused this file (see shaderlive.py, which remembers it until the file changes)."""

    def limit(self, parsed, controls):
        """The controls as this shader may have them (see shaderlive.py: the flash limit of Performance shaders)."""
        return controls

    def off(self, epoch=None, adopt=False):
        """The module was switched off, or Vibes was stopped: take the shader off the screen if one is on. With
        `epoch`, also stop a bare carrier (black, after a refused shader) that this epoch put there. Returns the
        player's epoch after its own stop if it stopped something, else None (the worker's queue goes by it). With
        `adopt` (the rotation's own clearing on its way out) the move is noted for the queue in the same step."""
        left = None
        with self._lock:
            player = self.api.player
            if epoch is None:
                epoch = self.playing["epoch"] if self.playing else None
            if epoch is not None:
                try:                        # the player checks the epoch and stops in one step: a clip started
                    with (getattr(player, "_lock", None) or locks.make("player")):      # in between is never stopped
                        cleared = player.clear_source(epoch)
                        if cleared:
                            left = player.source_epoch
                            self._made(left)
                            if adopt:
                                self.adopt(epoch, left)
                except PlayerError:
                    cleared = False
                fx = getattr(self.api, "effects", None)
                if cleared and fx is not None and fx is not self and fx.on is not None:
                    fx.sweep()              # an effect that was on over the shader went with it (D74): its text goes too
            if self.on_screen() is None:    # nothing of ours is showing (another shader may have taken the screen)
                self.playing = None
                self._cleanup({player.source_shader} if player.source_shader else set())
        return left

    # -- uploads --
    def upload(self, name, source, replace=False):
        """Store an ISF file from a full-access device. It is checked and translated first; what cannot be shown is
        refused with the reason and never stored."""
        if not isinstance(name, str) or not FILE.fullmatch(name) or not valid_name(name):
            raise ApiError(400, "a shader file is named with letters, digits, spaces or . _ - and ends in .fs")
        if not isinstance(source, str):
            raise ApiError(400, "send the shader text")
        if not isinstance(replace, bool):
            raise ApiError(400, "replace must be true or false")
        if self._bundled(name):
            raise ApiError(409, "%s is the name of a bundled shader; choose another name" % name)
        try:
            data = source.encode("utf-8")
            parsed = self.check_upload(data)
        except UnicodeEncodeError:
            raise ApiError(422, "%s: the file is not plain text" % name)
        except ShaderError as e:
            raise ApiError(422, "%s: %s" % (name, e))
        # What the GPU would refuse and can be fixed safely is fixed here (D177); the text as it came is kept beside it.
        original, skipped = None, ""
        fixed, corrected = correct(source, self.log)
        if corrected:
            try:
                parsed, original, data = self.check_upload(fixed.encode("utf-8")), data, fixed.encode("utf-8")
            except ShaderError as e:        # the corrected text is refused (too large, say): the file is kept as it came
                corrected, skipped = [], "the corrected file would be refused (%s), so it is kept as it came" % e
        with self._lock:
            try:
                os.makedirs(self.dir, mode=0o750, exist_ok=True)
            except OSError as e:
                raise ApiError(500, "the shaders folder is not writable: %s" % (e.strerror or e))
            if os.path.islink(self.dir):
                raise ApiError(500, "the shaders folder is a link; refusing to write there")
            final = os.path.join(self.dir, name)
            exists = os.path.lexists(final)
            if exists and not replace:
                raise ApiError(409, "a shader with that name already exists")
            if os.path.islink(final):
                raise ApiError(409, "refusing to replace a link")
            # a file hidden behind a bundled shader of the same name is not one of the owner's usable uploads
            if not exists and len([n for n in self._names(self.dir) if not self._bundled(n)]) >= MAX_UPLOADS:
                raise ApiError(409, "at most %d uploaded shaders; delete one first" % MAX_UPLOADS)
            if original is not None:        # the text as it came is on the disk before the corrected file is
                self._keep_original(name, original)
            tmp = os.path.join(self.dir, ".upload-%d-%d" % (os.getpid(), threading.get_ident()))
            try:
                try:
                    os.unlink(tmp)
                except FileNotFoundError:
                    pass
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o640)
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
                    f.flush()
                    os.fsync(f.fileno())
                if replace:
                    os.replace(tmp, final)
                else:
                    try:
                        os.link(tmp, final)             # never overwrites silently
                    except FileExistsError:
                        raise ApiError(409, "a shader with that name already exists")
                    os.unlink(tmp)
            except OSError as e:
                raise ApiError(500, "could not store the shader: %s" % (e.strerror or e))
            finally:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
            if original is None:            # an older copy of a file that now needed nothing goes
                self._keep_original(name, None)
        # What the upload's answer says of the file (D177): what was corrected, in plain words, the controls found,
        # and when the GPU looks at it. No renderer can build a program without showing it, so that is at first play.
        out = {"name": name, "size": len(data), "accepted": True, "corrected": list(corrected),
               "controls": len(parsed["inputs"]), "gpu": "first play"}
        if skipped:
            out["not_corrected"] = skipped
        thumbs = self._thumbs()
        if thumbs is not None and not os.path.islink(final):
            # D181: its picture is asked for at the front of the queue, made at once on a screen that shows nothing
            out.update(upload_thumb(thumbs, os.path.realpath(final)))
        return out

    def paste(self, body):
        """Store pasted shader code (D183): ISF code, or the Image tab of a Shadertoy shader, made into an ISF file and
        then uploaded like any file. Answers (the upload's answer, {"kind", "converted", "notes"})."""
        from . import shaderpaste
        name, code = body.get("name"), body.get("code")
        if isinstance(name, str) and name and not name.endswith(".fs"):
            name += ".fs"
        if not isinstance(name, str) or not FILE.fullmatch(name) or not valid_name(name):
            raise ApiError(400, "Name is missing or not usable: letters, digits, spaces or . _ -, at most 60 characters")
        notes = []
        try:
            kind = shaderpaste.recognise(code)
            text = shaderpaste.convert(code, kind, name[:-3], body.get("source"), body.get("credit"), body.get("licence"), notes)
        except shaderpaste.PasteError as e:
            raise ApiError(e.status, str(e) if e.status == 400 else "%s: %s" % (name, e))
        uploaded = self.upload(name, text, body.get("replace", False))
        return uploaded, {"kind": kind, "converted": text != code, "notes": notes}

    @staticmethod
    def original_name(name):
        """The file that keeps an upload's text as it came, when the node corrected it: a dot file, never listed."""
        return ".%s.original" % name

    def _keep_original(self, name, original):
        """Keep the text as it came beside a corrected upload, or remove an older one when this upload needed nothing.
        Under the lock. A failure here costs only the copy: the corrected file is stored."""
        path = os.path.join(self.dir, self.original_name(name))
        try:
            if original is None:
                if os.path.lexists(path):
                    os.unlink(path)
                return
            tmp = path + ".tmp"
            if os.path.lexists(tmp):
                os.unlink(tmp)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o640)
            with os.fdopen(fd, "wb") as f:
                f.write(original)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except OSError as e:
            self.log("nxlx-web: the text as it came of %s was not kept: %s" % (name, e.strerror or e))

    def read(self, data, native=None):
        """A file's text, parsed as the kind this library holds; on the New renderer with its passes (D106 step c)."""
        if native is None:
            native = self.native()
        return parse(data, passes=True) if native else parse(data)      # classic: the call it always was

    def check_upload(self, data):
        """The parsed file; raises ShaderError unless this file's text can be shown."""
        parsed = self.read(data)
        if parsed.get("targets") or parsed.get("plan", [None]) != [None]:
            translate_native(parsed, (1280, 720))
        else:
            translate(parsed, (1280, 720))
        return parsed

    def delete(self, sid):
        path, source = self._path(sid)
        if source not in ("uploaded", "drive"):
            # An upload of the same name that was there before the bundled file came is hidden behind it (the
            # library says so with "hides_upload"): deleting by that name removes the upload, never the bundled file.
            path = self._hidden_upload(sid)
            if not path:
                raise ApiError(409, "a bundled shader cannot be deleted; switch it off for Vibes instead")
        real = os.path.realpath(path)
        with self._lock:
            try:
                os.unlink(path)
            except OSError as e:
                raise ApiError(500, "could not delete: %s" % (e.strerror or e))
            thumbs = self._thumbs()
            if thumbs is not None:
                thumbs.forget(real)                 # its picture goes with it (D181)
            if source != "drive":
                self._keep_original(sid, None)
            if self.error and self.error["id"] == sid:      # a refusal of a file that is gone says nothing any more
                self.error = None
            cfg = self.config()
            hit = self._bundled(sid)        # one of the project's own keeps its entry: there it is that shader's switch
            if sid in cfg["disabled"] and not (hit and hit[1] == PACK_OWN):
                cfg["disabled"] = [n for n in cfg["disabled"] if n != sid]
                self._save(cfg)

    # -- requests --
    def state(self):
        cfg = self.config()
        showing = self.on_screen() if self.enabled() else None
        playing = None
        if showing:
            playing = {"id": showing["id"], "name": showing["id"][:-3], "values": dict(showing["values"]), "checked": showing["checked"]}
            for x in self._fresh(showing.get("desc") or "nxlx shader"):     # its own pass, never the one before it
                if isinstance(x.get("avg"), (int, float)) and not isinstance(x["avg"], bool) and x["avg"] > 0:
                    playing["pass_ms"] = round(x["avg"] / 1e6, 2)
        vibes = getattr(self.api, "vibes", None)
        size = render_size(self.screen(), self.height_for(showing["id"] if showing else None, cfg))
        rows = self.library() if self.enabled() else []
        self._with_thumbs(rows)
        return {"enabled": self.enabled(), "shaders": rows, "playing": playing,
                "error": self.error, "vibes": vibes.status() if vibes else {"running": False},
                "config": {"dwell": cfg["dwell"], "vary": cfg["vary"], "height": cfg["height"]},
                "render": {"width": size[0], "height": size[1], "fps": CARRIER_FPS, "heights": list(HEIGHTS)},
                "limits": {"bytes": MAX_SOURCE, "inputs": MAX_INPUTS, "uploads": MAX_UPLOADS, "dwell": [DWELL_MIN, DWELL_MAX]}}

    def _thumbs(self):
        """The node's thumbnails when they draw shaders (D181), for a generator library; else None."""
        thumbs = getattr(self.api, "thumbs", None)
        return thumbs if self.KIND == GENERATOR and thumbs is not None and getattr(thumbs, "shaders", False) else None

    def queue_thumbs(self):
        """Ask for the picture of every shader of the library, at the panel's start (D181): they are made at the node's
        first quiet moments (mctl/thumbs.py), so a node nobody has listed yet has them too. Answers how many were asked
        for (0 when the module is off or there are no shader pictures here)."""
        if self._thumbs() is None or not self.enabled():
            return 0
        rows = self.library()
        self._with_thumbs(rows)
        return len([r for r in rows if not r.get("error") and not r.get("refused")])

    def _with_thumbs(self, rows):
        """Put "thumb", the key of its picture, on each row whose picture is made (D181); the others are asked for.
        A shader that cannot be shown, or that this node's GPU refused, has none."""
        thumbs = self._thumbs()
        if thumbs is None:
            return
        for r in rows:
            if r.get("error") or r.get("refused"):
                continue
            try:
                path = os.path.realpath(self._path(r["id"])[0])
            except (ApiError, KeyError):
                continue
            key = thumbs.token(path)
            if key:
                r["thumb"] = key
            elif thumbs.gave_up(path):
                r["thumb_failed"] = True        # none comes soon: the panel stops looking for it

    def _need(self):
        if not self.enabled():
            raise ApiError(409, "turn on the Shaders and Vibes module in System first")

    def api_get(self, body, device, client):
        return self.state()

    def api_play(self, body, device, client):
        """{"id": "name.fs", "values"?: {input: number}}: show one shader until something else is played."""
        self._need()
        vibes = getattr(self.api, "vibes", None)
        if vibes:
            vibes.yield_screen()                    # the operator chose a shader: the rotation ends
        try:
            result = self.show(body.get("id"), body.get("values"))
        except ShaderError as e:
            raise ApiError(422, str(e))
        if not result["ok"]:
            if not result["showing"]:
                self.off(result["epoch"])           # nothing to go back to: stop, which leaves the screen black
            raise ApiError(422, "the player refused %s: %s. %s" % (
                result["id"], result["error"], "The shader before it is back on." if result["showing"] else "The screen is black."))
        return self.state()

    def api_set(self, body, device, client):
        """One change (an Operator or an Owner, D80): {"action": "upload", "name", "source", "replace"?},
        {"action": "paste", "name", "code", "source"?, "credit"?, "licence"?, "replace"?} (D183), {"action": "delete", "id"},
        {"action": "vibes", "id", "on"} (in or out of the Vibes rotation), {"action": "config", "dwell"?, "vary"?,
        "height"?}."""
        self._need()
        action = body.get("action")
        again = None
        uploaded = pasted = None
        if action == "paste":
            uploaded, pasted = self.paste(body)
            if body.get("replace"):
                again = self.sources_again(uploaded["name"])
        elif action == "upload":
            uploaded = self.upload(body.get("name"), body.get("source"), body.get("replace", False))
            if body.get("replace"):
                again = self.sources_again(body.get("name"))
        elif action == "delete":
            self.delete(body.get("id"))
        elif action == "vibes":
            sid, on = body.get("id"), body.get("on")
            self._path(sid)
            if not isinstance(on, bool):
                raise ApiError(400, "on must be true or false")
            cfg = self.config()
            if self._opt_in(sid):                   # a third-party pack's shader, or one of ours made for performing
                cfg["included"] = [n for n in cfg.get("included", []) if n != sid] + ([sid] if on else [])
            else:
                cfg["disabled"] = [n for n in cfg["disabled"] if n != sid] + ([] if on else [sid])
            self._save(cfg)
        elif action == "config":
            cfg = self.config()
            self._config_keys(cfg, body)
            self._save(cfg)
        else:
            raise ApiError(400, "action must be upload, paste, delete, vibes or config")
        state = self.with_sources(self.state(), again)
        if pasted:
            state = dict(state, pasted=pasted)
        return dict(state, uploaded=uploaded) if uploaded else state

    @staticmethod
    def with_sources(state, again):
        """The answer of a change, with the sources whose shader could not be built again (sources_again), if any."""
        if again and again.get("not_rebuilt"):
            return dict(state, sources_not_rebuilt=again["not_rebuilt"])
        return state

    def sources_again(self, sid=None):
        """A generator that plays as a source 2 to N (D106 step d) is built again when its file is replaced, or when
        Picture detail changes (all of them): Source 1's shader is this engine's own, those are the chains'."""
        chains = getattr(self.api, "chains", None)
        if chains is None or self.KIND != GENERATOR:
            return {"rebuilt": [], "not_rebuilt": []}
        return chains.rebuild_generators(sid)

    @staticmethod
    def _config_keys(cfg, body):
        """Put the "config" action's dwell, vary and height into `cfg`, each checked. Raises ApiError."""
        if "dwell" in body:
            d = body["dwell"]
            if isinstance(d, bool) or not isinstance(d, (int, float)) or d != d or not DWELL_MIN <= d <= DWELL_MAX:
                raise ApiError(400, "each shader stays %d to %d seconds" % (DWELL_MIN, DWELL_MAX))
            cfg["dwell"] = int(d)
        if "vary" in body:
            if not isinstance(body["vary"], bool):
                raise ApiError(400, "vary must be true or false")
            cfg["vary"] = body["vary"]
        if "height" in body:
            if isinstance(body["height"], bool) or body["height"] not in HEIGHTS:
                raise ApiError(400, "height must be one of %s" % ", ".join(str(h) for h in HEIGHTS))
            cfg["height"] = body["height"]
