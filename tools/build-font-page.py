#!/usr/bin/env python3
"""Bakes icons/icons.txt into the resource pack Proxal offers the client, and into
the stylesheet the dashboard draws the same icons with.

The codepoints are CJK Extension A (U+3400+): 1.8.9's glyph_sizes.bin gives them
a full cell, while the Private Use Area would render ~1.5px wide. Not the CJK
Compatibility Ideographs (U+F900+) either, which NFC silently rewrites.
DEFAULT_TAG_ICONS in src/blacklist/TagIcons.ts holds the same codepoints; a test
keeps the two in step.

The other ideographs of a baked page come out blank: the vanilla artwork may not
be redistributed.
"""

import hashlib
import json
import pathlib
import re
import sys
import zipfile

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / "icons" / "icons.txt"
PACK = ROOT / "resourcepack"
ARCHIVE = ROOT / "plugins" / "icons" / "proxal-icons.zip"
STYLESHEET = ROOT / "dashboard" / "design" / "icons.css"
FONT = "assets/minecraft/textures/font"
# OptiFine reads a font from here first, whichever pack has it. Without a copy, a
# pack of the player's own that fills this folder hides the icons.
HD_FONT = "assets/minecraft/mcpatcher/font"
# From 1.13 on the game reads this list, and from 1.20 on it no longer looks for
# pages by their name. It is added to the game's own, and 1.8 does not know it.
PROVIDERS = "assets/minecraft/font/default.json"

PAGE_SIZE = 256
CELL = PAGE_SIZE // 16
# The client draws a cell 8 GUI pixels wide, so one drawn pixel fills 2x2 texels.
SCALE = CELL // 8
TONES = {"#": (255, 255, 255, 255), "+": (140, 140, 140, 255), ".": (0, 0, 0, 0)}


def read_icons(text: str) -> dict[int, list[str]]:
    icons: dict[int, list[str]] = {}
    rows: list[str] | None = None
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith(";"):
            continue
        header = re.fullmatch(r"\S+ ([0-9A-F]{4})", line)
        if header:
            codepoint = int(header[1], 16)
            if codepoint in icons:
                sys.exit(f"icons.txt:{number}: U+{codepoint:04X} is used twice")
            rows = icons[codepoint] = []
        elif rows is None or not re.fullmatch(r"[#+.]{1,8}", line):
            sys.exit(f"icons.txt:{number}: neither a header nor a row of up to 8 pixels: {line}")
        else:
            rows.append(line)
    for codepoint, rows in icons.items():
        if len(rows) not in (7, 8) or len({len(row) for row in rows}) != 1:
            sys.exit(f"icons.txt: U+{codepoint:04X} needs 7 or 8 rows of the same width")
    return icons


def stylesheet(source: str) -> str:
    icons = read_icons(source)
    # A test compares the hash, to notice icons that were changed but not rebuilt.
    out = [f"/* Built by tools/build-font-page.py from icons.txt {hashlib.sha256(source.encode()).hexdigest()} */"]
    for names, codepoint in re.findall(r"^(\S+) ([0-9A-F]{4})$", source, re.M):
        rows = icons[int(codepoint, 16)]
        paths = ""
        for tone, opacity in (("#", ""), ("+", " opacity='.55'")):
            runs = "".join(f"M{run.start()} {y}h{len(run[0])}v1h-{len(run[0])}z" for y, row in enumerate(rows) for run in re.finditer(re.escape(tone) + "+", row))
            if runs:
                paths += f"<path{opacity} d='{runs}'/>"
        svg = f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {len(rows[0])} {len(rows)}' shape-rendering='crispEdges'>{paths}</svg>"
        # "?" cannot stand in a class name.
        selector = ", ".join(f".icon-{'unknown' if name == '?' else name}" for name in names.split(","))
        out.append(f'{selector} {{ --icon: url("data:image/svg+xml,{svg.replace("<", "%3C").replace(">", "%3E")}"); }}')
    return "\n".join(out) + "\n"


def provider(page: int, codepoints: set[int]) -> dict[str, object]:
    # NUL leaves a cell out, so that the game's own ideographs stay.
    cells = [chr(c) if c in codepoints else "\0" for c in range(page << 8, (page + 1) << 8)]
    rows = ["".join(cells[at : at + 16]) for at in range(0, 256, 16)]
    return {"type": "bitmap", "file": f"minecraft:font/unicode_page_{page:02x}.png", "height": 8, "ascent": 7, "chars": rows}


def main() -> None:
    source = SOURCE.read_text(encoding="utf8")
    pages: dict[int, Image.Image] = {}
    icons = read_icons(source)
    for codepoint, rows in icons.items():
        page = pages.setdefault(codepoint >> 8, Image.new("RGBA", (PAGE_SIZE, PAGE_SIZE)))
        left, top = (codepoint & 0xF) * CELL, (codepoint >> 4 & 0xF) * CELL
        for y, row in enumerate(rows):
            for x, tone in enumerate(row):
                at = (left + x * SCALE, top + y * SCALE)
                page.paste(TONES[tone], (*at, at[0] + SCALE, at[1] + SCALE))

    (PACK / FONT).mkdir(parents=True, exist_ok=True)
    for number, page in pages.items():
        page.save(PACK / FONT / f"unicode_page_{number:02x}.png")
    (PACK / PROVIDERS).parent.mkdir(parents=True, exist_ok=True)
    fonts = {"providers": [provider(number, set(icons)) for number in pages]}
    (PACK / PROVIDERS).write_text(json.dumps(fonts, indent=2) + "\n", encoding="utf8")
    mcmeta = {"pack": {"pack_format": 1, "description": "Proxal icons"}}
    (PACK / "pack.mcmeta").write_text(json.dumps(mcmeta, indent=2) + "\n", encoding="utf8")

    files = {"pack.mcmeta": PACK / "pack.mcmeta", "icons.txt": SOURCE, PROVIDERS: PACK / PROVIDERS}
    files |= {f"{d}/unicode_page_{n:02x}.png": PACK / FONT / f"unicode_page_{n:02x}.png" for d in (FONT, HD_FONT) for n in pages}
    with zipfile.ZipFile(ARCHIVE, "w") as archive:
        for name, path in files.items():
            # ZipInfo's fixed date: the client caches the pack by hash, so the same
            # icons have to give the same bytes. Stored, so a test can find icons.txt.
            archive.writestr(zipfile.ZipInfo(name), path.read_bytes())
    STYLESHEET.write_text(stylesheet(source), encoding="utf8")
    print(f"wrote {ARCHIVE} and {STYLESHEET}")


if __name__ == "__main__":
    main()
