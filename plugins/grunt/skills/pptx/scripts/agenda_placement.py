#!/usr/bin/env python3
"""Prepare a Grunt agenda for a .pptx built outside PowerPoint.

A Grunt agenda is not an asset. It is a set of agenda objects, at most one per slide: chapter objects and
table-of-contents objects. Every one of them draws the deck's whole chapter list, which Grunt works out from
the slides in order, so an agenda is drawn for a finished deck as a whole and never one slide at a time.

    outline   Read the finished deck and print the deck arguments of the Grunt MCP tool
              create_agenda_placement: slide size, slide count, hidden slides, theme, and a fingerprint of
              the slide order. Add bounds and items to them and call the tool.

    download  Download the placement the tool's link serves to a private JSON file for insert_chart.py's
              {"agenda": FILE} manifest entry. The link is short-lived and carries a bearer token: read it
              from --url-file or stdin, never from the command line.

The fingerprint ties a placement to the slides it was drawn for. insert_chart.py refuses a placement when the
deck's slides were added, removed, reordered, hidden or shown since: make the agenda last, or make it again.
"""

import argparse
import base64
import binascii
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from lxml import etree

# `python -I` leaves the script's own folder off sys.path; the helpers import each other.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from pptx_validation import validate_agenda_placement

P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
THEME_REL_TYPE = f"{R_NS}/theme"
EMU_PER_POINT = 12700

# What a serialized Grunt agenda object starts with: its type's name, in the object tag's payload.
AGENDA_TYPE_MARK = b"Altua.Oak.Core.DocumentModel.Agenda"
CHUNKED_TAG_PREFIX = re.compile(r"-\d+-")

AGENDA_PATH_PATTERN = re.compile(
    r"^/(?:assets/|api/)?agenda/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$")

# The theme colours Grunt draws with, and the slide master's colour-map entry each comes from.
THEME_COLOURS = (("text1", "tx1"), ("background1", "bg1"), ("text2", "tx2"), ("background2", "bg2"),
                 ("accent1", "accent1"), ("accent2", "accent2"), ("accent3", "accent3"),
                 ("accent4", "accent4"), ("accent5", "accent5"), ("accent6", "accent6"))
HEX_COLOUR = re.compile(r"[0-9a-fA-F]{6}\Z")


def is_agenda_payload(value):
    """Whether a GRUNT-X-PAGEOBJECT tag value is a serialized Grunt agenda object."""
    if not isinstance(value, str):
        return False
    prefix = CHUNKED_TAG_PREFIX.match(value)
    head = (value[prefix.end():] if prefix else value)[:512]
    try:
        return AGENDA_TYPE_MARK in base64.b64decode(head[:len(head) - len(head) % 4], validate=True)
    except (binascii.Error, ValueError):
        return False


def _shape_tags(slide, shape):
    tags = {}
    for reference in shape.iter(f"{{{P_NS}}}tags"):
        relation = reference.get(f"{{{R_NS}}}id")
        if relation in slide.part.rels:
            tags.update((tag.get("name", "").upper(), tag.get("val", ""))
                        for tag in etree.fromstring(slide.part.related_part(relation).blob).iter(f"{{{P_NS}}}tag"))
    return tags


def deck_state(prs):
    """What an agenda placement is drawn for: the slide size, the slides in order with those that are hidden,
    a fingerprint of all of that, and the slides that already hold a Grunt agenda object (1-based numbers)."""
    slide_ids = [item.get("id") for item in prs.element.iter(f"{{{P_NS}}}sldId")]
    hidden, agenda = [], []
    for number, slide in enumerate(prs.slides, 1):
        if slide._element.get("show") in ("0", "false"):
            hidden.append(number)
        shapes = slide._element.iter(f"{{{P_NS}}}sp", f"{{{P_NS}}}pic", f"{{{P_NS}}}grpSp", f"{{{P_NS}}}graphicFrame")
        if any(is_agenda_payload(_shape_tags(slide, shape).get("GRUNT-X-PAGEOBJECT")) for shape in shapes):
            agenda.append(number)
    lines = ["grunt-agenda-deck-v1", f"{prs.slide_width}x{prs.slide_height}"]
    lines += [f"{slide_id}:{'hidden' if number in hidden else 'shown'}" for number, slide_id in enumerate(slide_ids, 1)]
    return {
        "slide_count": len(slide_ids),
        "slide_width": prs.slide_width / EMU_PER_POINT,
        "slide_height": prs.slide_height / EMU_PER_POINT,
        "hidden_slides": hidden,
        "agenda_slides": agenda,
        "fingerprint": hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest(),
    }


def deck_theme(prs):
    """The deck's body font and theme colours as Grunt takes them, or None where the deck's first slide master
    does not give all of them. The add-in redraws the agenda with the deck's own theme either way; this only
    makes the picture a viewer without Grunt sees match the deck."""
    try:
        master = prs.slide_masters[0]
        theme = etree.fromstring(next(rel.target_part.blob for rel in master.part.rels.values()
                                      if rel.reltype == THEME_REL_TYPE and not rel.is_external))
        colour_map = master._element.find(f"{{{P_NS}}}clrMap")
        scheme = {}
        for entry in theme.find(f".//{{{A_NS}}}clrScheme"):
            colour = entry.find(f"{{{A_NS}}}srgbClr")
            value = colour.get("val") if colour is not None else None
            if value is None:
                system = entry.find(f"{{{A_NS}}}sysClr")
                value = system.get("lastClr") if system is not None else None
            if value and HEX_COLOUR.match(value):
                scheme[etree.QName(entry).localname] = f"#{value.upper()}"
        colours = {name: scheme[colour_map.get(source)] for name, source in THEME_COLOURS}
        font = theme.find(f".//{{{A_NS}}}fontScheme/{{{A_NS}}}minorFont/{{{A_NS}}}latin").get("typeface")
    except (AttributeError, IndexError, KeyError, StopIteration, TypeError, ValueError):
        return None
    theme_arguments = {"colors": colours}
    if font and font.strip() and len(font) <= 100:
        theme_arguments["font"] = font.strip()
    return theme_arguments


def existing_agenda_error(slides):
    numbers = ", ".join(str(number) for number in slides)
    return (f"The deck already has Grunt agenda objects (slide {numbers}). A placement draws the whole agenda and "
            "does not know those chapters, so it cannot be added to them. Add or change chapters in PowerPoint "
            "with the Grunt add-in, or build the agenda into a copy of the deck that has none.")


def outline(pptx):
    """The deck arguments of create_agenda_placement for the finished deck at `pptx`."""
    from pptx import Presentation
    prs = Presentation(pptx)
    state = deck_state(prs)
    if state["slide_count"] == 0:
        raise ValueError("The deck has no slides.")
    if state["agenda_slides"]:
        raise ValueError(existing_agenda_error(state["agenda_slides"]))
    arguments = {
        "slideWidth": round(state["slide_width"], 4),
        "slideHeight": round(state["slide_height"], 4),
        "slideCount": state["slide_count"],
        "hiddenSlides": state["hidden_slides"],
        "deckFingerprint": state["fingerprint"],
    }
    theme = deck_theme(prs)
    if theme:
        arguments["theme"] = theme
    return arguments


def parse_placement_url(url, allowed_origins):
    """The placement id of a well-formed agenda placement link on an allowed origin, else None.

    The link is https://<origin>/agenda/<placement id>?token=<token>, and the token names the same placement.
    Nothing else is accepted: no credentials, no fragment, no other query field, no repeated field."""
    from download_chart import TOKEN_ID_LENGTH, is_structurally_valid_token
    if not isinstance(url, str) or any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        return None
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        return None
    if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None:
        return None
    if parsed.fragment or "#" in url:
        return None
    origin = f"https://{parsed.hostname}" + (f":{port}" if port is not None else "")
    path = AGENDA_PATH_PATTERN.match(parsed.path)
    if origin not in allowed_origins or not path:
        return None
    try:
        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        return None
    if set(query) != {"token"} or len(query["token"]) != 1:
        return None
    token, placement_id = query["token"][0], path.group(1).lower()
    if not is_structurally_valid_token(token) or token[:TOKEN_ID_LENGTH].lower() != placement_id.replace("-", ""):
        return None
    return placement_id


def download(url, output_path, allowed_origins):
    """Download and check the placement at `url`, save it as a private file, and return it."""
    from download_chart import MAX_PPTX_RESPONSE_BYTES, _fetch_bytes, _write_private_file, fail
    placement_id = parse_placement_url(url, allowed_origins)
    if placement_id is None:
        fail("Not an agenda placement link on a trusted origin. Pass the url create_agenda_placement returned, "
             "unchanged; for a server other than assets.grunt.io also pass --trust-origin.")
    content = _fetch_bytes(url, "application/json", MAX_PPTX_RESPONSE_BYTES,
                           "An agenda placement link works for a short time; call create_agenda_placement again.")
    try:
        document = json.loads(content.decode("utf-8"))
        validate_agenda_placement(document)
    except (UnicodeDecodeError, ValueError) as error:
        message = str(error) if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError) else ""
        fail("The response is not an agenda placement." + (f" {message}" if message else ""))
    if str(document.get("placementId", "")).lower() != placement_id:
        fail("The response is another placement than the link names.")
    # The link is a bearer capability and is not needed again: it stays out of the file and the deck.
    _write_private_file(output_path, json.dumps(document).encode("utf-8"))
    return document


def placement_summary(path, document):
    """Describe a saved agenda placement without its payloads or chapter titles."""
    from download_chart import svg_font_families
    families = []
    for item in document["objects"]:
        for family in svg_font_families(item["svg"].encode("utf-8")):
            if family not in families:
                families.append(family)
    return {
        "placement_path": path,
        "slide_count": document["deck"]["slideCount"],
        "object_count": len(document["objects"]),
        "objects": [{"slide_number": item["slideNumber"], "kind": item["kind"], "number": item.get("number"),
                     "bounds_inches": {key: round(item["svgBounds"][name] / 72, 3) for key, name in
                                       (("left", "x"), ("top", "y"), ("width", "width"), ("height", "height"))}}
                    for item in document["objects"]],
        "font_families": families,
    }


def main():
    from download_chart import (DEFAULT_ASSET_LINK_ORIGINS, _NoEchoArgumentParser, _validate_trust_origin, fail,
                                read_url)
    parser = _NoEchoArgumentParser(description="Prepare a Grunt agenda for a .pptx built outside PowerPoint.")
    commands = parser.add_subparsers(dest="command", required=True)
    outline_parser = commands.add_parser(
        "outline", help="Print the deck arguments of create_agenda_placement for a finished deck")
    outline_parser.add_argument("--pptx", required=True, help="The finished deck, with every slide in its final order")
    download_parser = commands.add_parser(
        "download", help="Download an agenda placement to a private JSON file for insert_chart.py")
    download_parser.add_argument("--output", required=True, help="Output path for the private agenda placement JSON")
    download_parser.add_argument(
        "--url-file", default=None,
        help="Path to a file containing the placement link (one line). Deleted immediately after being read. "
             "If omitted, the link is read from stdin.")
    download_parser.add_argument(
        "--trust-origin", action="append", default=[], dest="trust_origin", type=_validate_trust_origin,
        metavar="ORIGIN",
        help="Additional HTTPS origin to trust for the placement link, in addition to https://assets.grunt.io. "
             "Repeatable. A link to any other origin is refused before any network request is made.")
    args = parser.parse_args()

    if args.command == "outline":
        try:
            print(json.dumps(outline(args.pptx), indent=2))
        except (ValueError, OSError, KeyError) as error:
            fail(str(error) if isinstance(error, ValueError) else "Could not read the deck as a .pptx file.")
        return

    url = read_url(args)
    allowed_origins = DEFAULT_ASSET_LINK_ORIGINS + tuple(
        origin for origin in args.trust_origin if origin not in DEFAULT_ASSET_LINK_ORIGINS)
    document = download(url, args.output, allowed_origins)
    print(json.dumps(placement_summary(args.output, document), indent=2))


if __name__ == "__main__":
    main()
