# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The panel's icon, drawn here: one drawing for every size and every use.

The mark is the "M tile": an M on the house near-black ("NXLX House": quiet ground, flat shapes, no gradient, no
glow). Its two stems are the house off-white and the V between them is lit green, drawn over the stems. It is four
flat shapes, so it is the same picture at 16 px in a browser tab, 180 px on an iPhone and 512 px in a launcher, and it
is written as an SVG as well as drawn as PNGs with the standard library, so nothing outside the repository is needed
to make it. The tile carries its own dark ground, so the one picture reads on a light tab and a dark one.

A phone asks the node for /favicon.ico, /apple-touch-icon.png and /apple-touch-icon-precomposed.png when someone
bookmarks the panel or puts it on the home screen; those three addresses are drawn when asked for (a PNG at each:
browsers take a PNG as a favicon), a few KB.

The panel saved as an app (D151, docs/WEBAPP.md) needs larger ones, named by the manifest: 192 and 512 px, a 512 px
"maskable" one (a launcher cuts it to its own shape, so the mark is drawn smaller, well inside the middle), a
monochrome outline of the whole M in one colour for a system that tints its icons, and the colour drawing as an SVG.
Those are files in mctl/web, written from this drawing by tools/make-icons.py and committed, so that what a launcher
is given is a file anybody can open and look at; tests/test_webapp.py holds the files to the drawing.

To change the mark: change `SHAPES` and the colours, run tools/make-icons.py, look at the pictures, commit them.
"""
import struct
import zlib

SIZE = 180                      # what an iPhone asks for; smaller uses scale it down
BACK = (11, 11, 13)             # #0b0b0d, the ground of the house look
MARK = (242, 239, 232)          # #f2efe8, its text colour: the M's stems
LIT = (61, 220, 151)            # #3ddc97, the house green: the M's V
PATHS = ("/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png")
TYPE = "image/png"
UNIT = 120                      # the drawing is laid out on a 120 by 120 picture (x, y), y down; the SVGs use it too


def _at(*corners):
    return tuple((x / UNIT, y / UNIT) for x, y in corners)


# The V's outer edge, from the top of a stem's outer side down to the V's point; where it crosses the stem's inner
# side is where the stem's top meets the V. Each stem stops at that edge, so no shape lies over another: an edge
# pixel's colours then add up to the whole pixel, and the M's top is one clean line (the V's) over the stems.
_CUT = 32 + (44.32 - 30.88) * (79.04 - 32) / (60 - 30.88)
# The M: two stems and the V's two arms, mirror images about the middle. Each is (colour, corners) and each is a
# convex shape (the PNG fill below needs that; tests/test_webapp.py checks it), in parts of the picture.
SHAPES = (
    (MARK, _at((30.88, 32), (44.32, _CUT), (44.32, 88), (30.88, 88))),
    (MARK, _at((75.68, _CUT), (89.12, 32), (89.12, 88), (75.68, 88))),
    (LIT, _at((30.88, 32), (46.56, 32), (60, 53.73), (60, 79.04))),
    (LIT, _at((73.44, 32), (89.12, 32), (60, 79.04), (60, 53.73))),
)
# In the SVGs each stem runs on under the V, its top a line from the V's top corner to UNDER below the top on its
# inner side. A browser smooths each shape's edge on its own, so two shapes that only touch let the ground show
# through as a hairline; with the stem under the V, the V's smoothed edge lies over off-white instead. The stem's top
# still stays below the V's top edge, so the M's top is the V's alone (no off-white mixed into it). The PNGs are drawn
# from SHAPES, where no shape lies over another and the colours add up exactly.
UNDER = 7.5
SVG_SHAPES = (
    (MARK, _at((30.88, 32), (44.32, 32 + UNDER), (44.32, 88), (30.88, 88))),
    (MARK, _at((75.68, 32 + UNDER), (89.12, 32), (89.12, 88), (75.68, 88))),
) + SHAPES[2:]
MASKABLE = 0.85                 # the mark's size in the maskable icon, about the middle of the picture
SAFE = 0.40                     # a launcher may cut away everything outside a circle of this radius (W3C manifest)
# The files tools/make-icons.py writes into mctl/web: name -> (size, the mark's scale). The manifest names the same.
FILES = {"icon-192.png": (192, 1.0), "icon-512.png": (512, 1.0), "icon-maskable-512.png": (512, MASKABLE)}
OUTLINE = "icon-mono.svg"
DRAWING = "icon.svg"
_GRID = 8                       # sample lines down a pixel, for the smoothed edges (across, it is exact)

_cache = {}


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def shapes(scale=1.0, drawn=None):
    """The shapes (SHAPES unless others are given) as (colour, corner list), made smaller or larger about the
    picture's middle."""
    return tuple((c, tuple((0.5 + (x - 0.5) * scale, 0.5 + (y - 0.5) * scale) for x, y in s))
                 for c, s in (SHAPES if drawn is None else drawn))


def _layers(placed):
    """The shapes in drawing order, the ones next to each other in one colour taken together: [(colour, [shape])]."""
    out = []
    for colour, shape in placed:
        if out and out[-1][0] == colour:
            out[-1][1].append(shape)
        else:
            out.append((colour, [shape]))
    return out


def _span(shape, y):
    """Where a convex shape lies along the horizontal line at y: (left, right), or None."""
    xs = []
    for i in range(len(shape)):
        (ax, ay), (bx, by) = shape[i], shape[(i + 1) % len(shape)]
        if ay == by:
            continue
        if min(ay, by) <= y <= max(ay, by):
            xs.append(ax + (bx - ax) * (y - ay) / (by - ay))
    return (min(xs), max(xs)) if len(xs) >= 2 else None


def _union(spans):
    out = []
    for lo, hi in sorted(spans):
        if out and lo <= out[-1][1]:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return out


def png(size=SIZE, scale=1.0):
    """The icon as PNG bytes (RGB, no transparency: iOS paints a transparent home-screen icon black). The edges of
    the mark are smoothed: a pixel gets each colour by how much of it that colour's shapes cover, and the ground for
    the rest (no shape lies over one of another colour, so the parts add up to the pixel)."""
    if isinstance(size, bool) or not isinstance(size, int) or not 16 <= size <= 512:
        raise ValueError("size must be 16 to 512")
    if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not 0.25 <= scale <= 1.0:
        raise ValueError("scale must be 0.25 to 1")
    key = (size, float(scale))
    if key in _cache:
        return _cache[key]
    placed = shapes(scale)
    layers = _layers(placed)
    # only the rows a shape's box touches are sampled; the rest is ground
    lo_y = int(min(y for _, s in placed for _, y in s) * size)
    hi_y = min(size - 1, int(max(y for _, s in placed for _, y in s) * size))
    back = bytes(BACK)
    mixes = {}
    full = _GRID * 16                               # coverage is counted in steps of 1/full

    def mixed(covers):
        if covers not in mixes:
            rest = full - sum(covers)
            mixes[covers] = bytes(int((BACK[i] * rest + sum(paint[i] * c for (paint, _), c in zip(layers, covers)))
                                      / full + 0.5) for i in range(3))
        return mixes[covers]
    rows = []
    for y in range(size):
        row = bytearray(b"\x00")                    # filter type 0 for this line
        if y < lo_y or y > hi_y:
            row += back * size
            rows.append(bytes(row))
            continue
        covers = []
        for _, group in layers:
            cover = [0.0] * size                    # per pixel: how much of the sample lines this colour holds
            for j in range(_GRID):
                line = (y + (j + 0.5) / _GRID) / size
                spans = [sp for sp in (_span(sh, line) for sh in group) if sp]
                for lo, hi in _union([(p * size, q * size) for p, q in spans]):
                    for x in range(max(0, int(lo)), min(size - 1, int(hi)) + 1):
                        cover[x] += max(0.0, min(x + 1.0, hi) - max(float(x), lo))
            covers.append([int(c / _GRID * full + 0.5) for c in cover])
        for x in range(size):
            at = tuple(c[x] for c in covers)
            row += mixed(at) if any(at) else back
        rows.append(bytes(row))
    data = (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + _chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + _chunk(b"IEND", b""))
    _cache[key] = data
    return data


def read(data):
    """(size, the picture's lines, unpacked) of a PNG this file wrote; ValueError for anything else. Two files are
    the same picture when this gives the same for both: the packed bytes themselves may differ from one zlib to
    another, so tools/make-icons.py and the tests compare this and not the files' bytes."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    at, packed, size, ended = 8, b"", None, False
    while at + 12 <= len(data) and not ended:
        n, kind = struct.unpack(">I", data[at:at + 4])[0], data[at + 4:at + 8]
        body = data[at + 8:at + 8 + n]
        if struct.unpack(">I", data[at + 8 + n:at + 12 + n])[0] != zlib.crc32(kind + body) & 0xFFFFFFFF:
            raise ValueError("a damaged PNG")
        if kind == b"IHDR":
            width, height, depth, colour, _, _, _ = struct.unpack(">IIBBBBB", body)
            if width != height or (depth, colour) != (8, 2):
                raise ValueError("not a square RGB picture of 8 bits")
            size = width
        elif kind == b"IDAT":
            packed += body
        ended = kind == b"IEND"
        at += 12 + n
    if not ended or at != len(data):                 # cut short, or something after the end
        raise ValueError("a damaged PNG")
    try:
        raw = zlib.decompress(packed)
    except zlib.error:
        raise ValueError("a damaged PNG")
    if size is None or len(raw) != size * (1 + 3 * size):
        raise ValueError("a damaged PNG")
    return size, raw


def _points(shape):
    return " ".join("%g,%g" % (round(x * UNIT, 2), round(y * UNIT, 2)) for x, y in shape)


def _svg(body):
    return ("<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors -->\n"
            "<!-- SPDX-License-Identifier: Apache-2.0 -->\n"
            "<!-- Written by tools/make-icons.py from mctl/icon.py; do not edit by hand. -->\n"
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d">%s</svg>\n' % (UNIT, UNIT, body))


def _hex(colour):
    return "#%02x%02x%02x" % colour


def _path(group):
    """Shapes as one SVG path: a browser smooths one path's outline once, so no seam shows where its parts meet.
    The corners all go the same way round, so where the parts lie over each other they fill as one."""
    return '<path d="%s"/>' % " ".join("M" + " L".join(_points(((x, y),)) for x, y in s) + " Z" for s in group)


def outline():
    """The whole M alone as an SVG text, stems and V as one path, with no ground and no colour of its own, for a
    system that tints its icons (the manifest's purpose "monochrome"). Drawn at the maskable size, since such an icon
    is cut to a shape too."""
    return _svg(_path([s for _, s in shapes(MASKABLE, SVG_SHAPES)]))


def drawing():
    """The whole icon as an SVG text: the ground, the stems as one path, then the V as one path over them (the
    PNGs are drawn from the same layout; SVG_SHAPES says how the SVG's stems differ)."""
    return _svg('<rect width="%d" height="%d" fill="%s"/>' % (UNIT, UNIT, _hex(BACK))
                + "".join('<g fill="%s">%s</g>' % (_hex(c), _path(g)) for c, g in _layers(shapes(1.0, SVG_SHAPES))))


def files():
    """{file name in mctl/web: its bytes}: what tools/make-icons.py writes and tests/test_webapp.py compares."""
    out = {name: png(size, scale) for name, (size, scale) in FILES.items()}
    out[OUTLINE] = outline().encode("ascii")
    out[DRAWING] = drawing().encode("ascii")
    return out
