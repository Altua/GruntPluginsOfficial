#!/usr/bin/env python3
"""Download a Grunt agenda and make its pictures ready for a Claude Slides deck.

A Grunt agenda is not an asset. The Grunt MCP tool create_agenda_placement draws the deck's whole agenda, one
picture per agenda slide, and returns a short-lived link. Read that link from stdin or --url-file; never put it
in argv. The download is the grunt-pptx skill's agenda_placement.py (HTTPS only, allowlisted origins, no redirects,
size and identity checks), which must sit next to this skill in the same plugin.

One SVG is written per agenda slide, changed as slides_svg.py changes a chart so that Slides keeps its text
styles. Each comes with the alt-text marker that names its chapter, which is how a Grunt add-in that supports
agenda pictures makes it an agenda object again after a PowerPoint download. The marker holds the chapter's own
title and level and grants nothing. The output contains no link or token. Diagnostics contain no URLs.
"""

import json
import re
import shutil
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import slides_svg  # noqa: E402

ALT_MARKER = re.compile(r"\[grunt-agenda:v1\.[A-Za-z0-9_-]{1,2048}\]\Z")


def load_agenda_helper():
    downloader = slides_svg.load_downloader()
    if not (slides_svg.DOWNLOADER_DIR / "agenda_placement.py").is_file():
        downloader.fail("The grunt-pptx skill's scripts/agenda_placement.py was not found next to this skill. "
                        "Install the whole Grunt plugin.")
    import agenda_placement  # noqa: E402 - located at runtime, beside download_chart.py
    return downloader, agenda_placement


def slides_pictures(document, output_dir):
    """Write one Slides-ready SVG per agenda object of `document` and describe each: its slide, its file, its
    marker and its box on the 1920 x 1080 canvas. Returns (pictures, warnings)."""
    output_dir = Path(output_dir)
    pictures, warnings, prepared = [], [], []
    for item in sorted(document["objects"], key=lambda item: item["slideNumber"]):
        marker = item.get("altMarker")
        if not isinstance(marker, str) or not ALT_MARKER.match(marker):
            raise ValueError("The placement has no picture marker for its agenda objects, so this Grunt cannot "
                             "make agenda pictures for Slides yet.")
        safe, notes = slides_svg.make_slides_safe(item["svg"].encode("utf-8"))
        width, height = slides_svg.svg_size(ET.fromstring(safe))
        if not width or not height:
            raise ValueError("An agenda picture has no usable width and height.")
        warnings.extend(note for note in notes if note not in warnings)
        prepared.append((item, marker, safe, width, height))

    output_dir.mkdir(parents=True, exist_ok=True)
    for item, marker, safe, width, height in prepared:
        path = output_dir / f"agenda-slide-{item['slideNumber']}.svg"
        path.write_bytes(safe)
        bounds = item["svgBounds"]
        pictures.append({
            "slide_number": item["slideNumber"],
            "kind": item["kind"],
            "number": item.get("number"),
            "svg_path": str(path),
            "alt_marker": marker,
            "slide_left": slides_svg.slide_pixels(bounds["x"]),
            "slide_top": slides_svg.slide_pixels(bounds["y"]),
            "slide_width": slides_svg.slide_pixels(width),
            "slide_height": slides_svg.slide_pixels(height),
        })
    return pictures, warnings


def main():
    downloader, agenda_placement = load_agenda_helper()
    parser = downloader._NoEchoArgumentParser(
        description="Download a Grunt agenda's pictures for a Claude Slides deck. "
                    "The link is never a command-line argument: pass --url-file or pipe it on stdin.")
    parser.add_argument("--output-dir", required=True, help="Folder for the Slides-ready SVGs (they contain no link).")
    parser.add_argument("--url-file", default=None,
                        help="File holding the placement link (one line). Deleted right after it is read. "
                             "If omitted, the link is read from stdin.")
    parser.add_argument("--trust-origin", action="append", default=[], type=downloader._validate_trust_origin,
                        metavar="ORIGIN", help="Another HTTPS origin to trust for the link, as in agenda_placement.py.")
    args = parser.parse_args()

    url = downloader.read_url(args)
    allowed = tuple(dict.fromkeys(downloader.DEFAULT_ASSET_LINK_ORIGINS + tuple(args.trust_origin)))

    # The placement holds the native payloads, which a Slides deck has no use for: keep it in a private folder
    # for the length of this run and write only the pictures.
    private = Path(tempfile.mkdtemp(prefix="grunt-slides-"))
    try:
        document = agenda_placement.download(url, str(private / "agenda.json"), allowed)
    finally:
        shutil.rmtree(private, ignore_errors=True)

    try:
        pictures, warnings = slides_pictures(document, args.output_dir)
    except ValueError as error:
        downloader.fail(str(error))

    families = []
    for picture in pictures:
        for family in downloader.svg_font_families(Path(picture["svg_path"]).read_bytes()):
            if family not in families:
                families.append(family)
    print(json.dumps({"pictures": pictures, "font_families": families, "warnings": warnings}, indent=2))


if __name__ == "__main__":
    main()
