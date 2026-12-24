#!/usr/bin/env python3
"""
Insert a Grunt web chart SVG into a PowerPoint file as an editable shape.

Attaches four small tags to the shape:

    GRUNT-WEB-ASSETID     -- the Grunt cloud asset identifier
    GRUNT-WEB-ASSETCOMMIT -- the specific version/commit of the asset
    GRUNT-WEB-REVISION-POLICY -- pinned (default), or explicit latest import
    GRUNT-WEB-LINK        -- the asset's canonical capability URL (design
                              docs/superpowers/specs/2026-08-27-grunt-asset-links-design.md
                              §6), i.e. the exact `data-grunt-src` value the SVG
                              itself carries. NEW in v2. Absent (not present at
                              all, never an empty string) when the SVG has no
                              valid carrier.

The Grunt add-in resolves GRUNT-WEB-LINK to its JSON manifest and follows
links.project with an edit capability to load the full native project. It checks
the asset ID and commit against the tags, then saves the model locally for
offline editing. No WSL route, development user, or API key is embedded.
Without the add-in, PowerPoint renders the SVG (with PNG fallback) as a static
image. Inspect the final deck in the intended slide renderer before delivery.

Native placements (manifest entries {"pptx": FILE, "slide": N}, FILE written by
download_chart.py --format pptx) also carry the add-in's own object tags:
GRUNT-PAGEOBJECT plus the serialized GRUNT-X-PAGEOBJECT/-DATASERVICE/-RESOURCES/
-SHAPEBOUNDS payloads, chunked exactly like the add-in's ChunkedTagAdapter. The add-in then
loads them like any saved Grunt deck, with no download on first open. Each object
becomes its own shape at the file's svgBounds (points, final slide position).
An object with a renderHash also gets GRUNT-RENDERHASH, the add-in's hash of its own
drawing: the add-in then leaves the picture as it is, and opening the deck changes nothing.
They get no GRUNT-WEB-REVISION-POLICY: a native shape is a snapshot of its commit.

An agenda placement (manifest entry {"agenda": FILE}, FILE written by agenda_placement.py
download) is a deck's whole Grunt agenda: one native shape per agenda slide, each on the
slide the file names. A Grunt agenda is not an asset, so these shapes carry the add-in's
object tags and no GRUNT-WEB-* tag at all. The entry is refused when the deck's slides are
not the ones the agenda was drawn for.

v2 fix (P0 finding, design doc §2.3): the PRIOR version of this script stripped
the SVG's `<!-- assetId:...,commitId:... -->` comment before embedding it into the
pptx, on the theory that ElementTree needed "clean" XML to parse dimensions from.
The 2026-08-27 P0 spike proved that's false -- ElementTree parses comments (in-root
or otherwise) without any issue -- so the stripping was both unnecessary AND a bug:
it silently mangled the embedded SVG bytes relative to what the server actually
served. This version parses dimensions/identity from a COPY of the bytes and
embeds the ORIGINAL bytes, untouched, byte-for-byte.

Identity (assetId/assetCommit/link) is parsed directly from the SVG file's own
root `data-grunt-src` carrier attribute (primary, fully structurally validated --
a port of @grunt-io/react's carrier.ts) or legacy in-root comment (fallback for
assetId/assetCommit only, parsed from a retained XML comment node -- never a
regex over raw bytes; see the parsing block below). --asset-id/--asset-commit CLI
flags remain as a last-resort override, but the default (and recommended) path
needs neither: the file is now the single source of truth for its own identity,
which eliminates the bash-variable-expansion failure class the old version of
this skill's Troubleshooting section warned about. Any override IS validated
(strict GUID/64-hex pattern) before use -- a malformed override is rejected with
a clear error, never silently embedded as a tag. There is no --link CLI override,
deliberately: the link carries a bearer token, and a CLI flag would put it in
argv (visible to other processes/users on the machine) -- see download_chart.py's
docstring for the same rule.

The embedded carrier's own origin must appear in an allowlist (DEFAULT_ASSET_LINK_ORIGINS,
`https://assets.grunt.io` by default) before GRUNT-WEB-LINK is written at all --
against any OTHER capability server, pass the repeatable --trust-origin flag
(e.g. `--trust-origin https://localhost:7299`) to extend that allowlist.
Origins are not secrets, so this is safe on argv. An origin is NEVER
auto-trusted merely because it appears inside the SVG being parsed -- trust
comes only from this flag or the built-in default, which is what keeps the
allowlist meaningful as a security boundary. A placement whose link is well
formed and for its own asset version, but on an origin outside the allowlist,
stops the whole batch with an error that names the origin and the flag: the
deck is never saved without that link just because the flag was forgotten.

The shape structure matches the Grunt add-in's native format:
  - <p:sp> shape (not <p:pic>)
  - <a:blipFill> inside <p:spPr> with PNG fallback + asvg:svgBlip extension
  - Shape named "Grunt object {assetId}"
  - Tags linked via <p:custDataLst>

Usage:
    python insert_chart.py \\
        --svg chart.svg \\
        --pptx template.pptx \\
        --output output.pptx \\
        --slide 0 \\
        --left 1.0 --top 1.0 --width 8.0 --height 4.5

    # Against a non-default capability server (e.g. staging or local dev), add
    # --trust-origin (repeatable), or the placement is refused with an error:
    python insert_chart.py \\
        --svg chart.svg \\
        --pptx template.pptx \\
        --output output.pptx \\
        --slide 0 \\
        --left 1.0 --top 1.0 --width 8.0 --height 4.5 \\
        --trust-origin https://localhost:7299

Dependencies: the skill's requirements.txt (python-pptx, lxml, resvg-py).
"""

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from lxml import etree
from pptx import Presentation
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.opc.package import Part
from pptx.opc.packuri import PackURI
from pptx.oxml import parse_xml
from pptx.util import Inches

import json
import uuid
import os
import tempfile

# `python -I` leaves the script's own folder off sys.path; the helpers import each other.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from pptx_validation import (validate_ppt_svg, fit_placement, svg_viewport, svg_dimensions_points,
                             validate_native_placement, validate_agenda_placement, placeholder_geometry_problems,
                             placeholder_geometry_report)
from agenda_placement import deck_state, existing_agenda_error


# ---------------------------------------------------------------------------
# XML Namespaces
# ---------------------------------------------------------------------------

P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
ASVG_NS = "http://schemas.microsoft.com/office/drawing/2016/SVG/main"
A16_NS = "http://schemas.microsoft.com/office/drawing/2014/main"

TAG_REL_TYPE = f"{R_NS}/tags"
TAG_CONTENT_TYPE = (
    "application/vnd.openxmlformats-officedocument.presentationml.tags+xml"
)
SVG_CONTENT_TYPE = "image/svg+xml"
SVG_EXT_URI = "{96DAC541-7B7A-43D3-8B79-37D633B846F1}"
CREATION_ID_URI = "{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}"


# ---------------------------------------------------------------------------
# SVG identity + dimension parsing
#
# NOTE: kept in sync (by hand -- these are self-contained skill scripts with no
# cross-file imports) with the equivalent block in download_chart.py and
# get_svg_info.py (both in this same scripts/ directory). If you change
# parsing behavior here, change it there too.
# ---------------------------------------------------------------------------

CARRIER_SRC_ATTR = "data-grunt-src"
CARRIER_VERSION_ATTR = "data-grunt-link-version"
CARRIER_VERSION = "1"

# The production capability origin -- @grunt-io/react's own default. This
# script has no implicit "download context" to also trust (unlike
# download_chart.py, which additionally trusts the origin it just downloaded
# from). --trust-origin (see main(), below) is the explicit equivalent here:
# any additional origin the caller wants trusted must be named on the command
# line -- never auto-trusted merely because it appears inside the SVG being
# parsed, which would defeat the allowlist entirely.
DEFAULT_ASSET_LINK_ORIGINS = ("https://assets.grunt.io",)

GUID_PATTERN = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
ASSET_PATH_PATTERN = re.compile(
    r"^/(?:assets/|api/)?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$"
)
COMMIT_PATTERN = re.compile(r"^[0-9a-fA-F]{64}$")

TOKEN_ID_LENGTH = 32
TOKEN_SECRET_TEXT_LENGTH = 52
TOKEN_SECRET_BYTE_LENGTH = 32
TOKEN_ID_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")
BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"


def is_canonical_base32_secret(text: str) -> bool:
    """See download_chart.py's identically-named function for the full
    docstring; kept in sync by hand."""
    output_bytes = 0
    buffer = 0
    bits_in_buffer = 0

    for raw_char in text:
        folded = raw_char.upper() if "a" <= raw_char <= "z" else raw_char
        try:
            value = BASE32_ALPHABET.index(folded)
        except ValueError:
            return False

        buffer = ((buffer << 5) | value) & 0x1FFF
        bits_in_buffer += 5

        if bits_in_buffer >= 8:
            bits_in_buffer -= 8
            if output_bytes >= TOKEN_SECRET_BYTE_LENGTH:
                return False
            output_bytes += 1

    if output_bytes != TOKEN_SECRET_BYTE_LENGTH:
        return False

    if bits_in_buffer > 0:
        leftover_mask = (1 << bits_in_buffer) - 1
        if buffer & leftover_mask:
            return False

    return True


def is_structurally_valid_token(token_text: str) -> bool:
    """See download_chart.py's identically-named function for the full
    docstring; kept in sync by hand."""
    if not token_text:
        return False

    first_dot = token_text.find(".")
    if first_dot < 0 or token_text.find(".", first_dot + 1) >= 0:
        return False

    id_segment = token_text[:first_dot]
    secret_segment = token_text[first_dot + 1:]

    if len(id_segment) != TOKEN_ID_LENGTH or not TOKEN_ID_PATTERN.match(id_segment):
        return False
    if len(secret_segment) != TOKEN_SECRET_TEXT_LENGTH:
        return False

    return is_canonical_base32_secret(secret_segment)


def parse_carrier_url(url: str, allowed_origins) -> dict | None:
    """See download_chart.py's identically-named function for the full
    docstring; kept in sync by hand."""
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None

    host = parsed.hostname or ""
    try:
        # `.port` is a property that re-parses/validates the port text on
        # every access (not just at urlsplit() time) and raises ValueError
        # for one that's out of range -- e.g. a hostile carrier URL with a
        # 6+ digit port. That must fail closed (carrier not found) like any
        # other malformed input here, never escape as an uncaught exception.
        port = parsed.port
    except ValueError:
        return None
    # `port == 0` is a valid, distinct port value (falsy in Python, but NOT
    # "no port was given") -- comparing `is not None` (never bare truthiness)
    # is what keeps e.g. `https://assets.grunt.io:0/...` from reconstructing to
    # the SAME origin string as the bare default `https://assets.grunt.io`,
    # which would otherwise let it pass the allowlist check below as an
    # impostor of the real default origin (verified live).
    origin = f"{parsed.scheme}://{host}" + (f":{port}" if port is not None else "")
    if parsed.scheme != "https" or origin not in allowed_origins:
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if parsed.fragment:
        return None

    path_match = ASSET_PATH_PATTERN.match(parsed.path)
    if not path_match:
        return None
    path_asset_id = path_match.group(1).lower()

    # keep_blank_values=True: parse_qs's DEFAULT behavior silently DROPS a
    # blank query value (`commit=` contributes nothing to the parsed dict),
    # which would let `commit=<valid>&commit=` (or the same for `token`)
    # slip past the "appears exactly once" checks below -- the blank
    # duplicate vanishes instead of being counted, leaving exactly one
    # (valid-looking) value. keep_blank_values=True counts it, so a blank
    # duplicate is correctly rejected as duplicate, not silently ignored.
    query = parse_qs(parsed.query, keep_blank_values=True)

    formats = query.get("format", [])
    if len(formats) > 1 or (formats and formats[0] != "manifest"):
        return None

    query_asset_id_values = query.get("assetId", [])
    if len(query_asset_id_values) > 1:
        return None
    if len(query_asset_id_values) == 1 and query_asset_id_values[0].lower() != path_asset_id:
        return None

    commit_values = query.get("commit", [])
    if len(commit_values) != 1 or not COMMIT_PATTERN.match(commit_values[0]):
        return None
    commit = commit_values[0].lower()

    token_values = query.get("token", [])
    if len(token_values) != 1 or not is_structurally_valid_token(token_values[0]):
        return None
    token = token_values[0]
    link_id = token[:token.index(".")].lower()

    return {
        "asset_id": path_asset_id,
        "asset_commit": commit,
        "token": token,
        "link_id": link_id,
    }


def _parse_legacy_comment_identity(svg_bytes: bytes) -> tuple:
    """See download_chart.py's identically-named function for the full
    docstring (retained XML comment nodes, direct children of root only --
    never regex-over-bytes); kept in sync by hand."""
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))
    try:
        root = ET.fromstring(svg_bytes, parser=parser)
    except ET.ParseError:
        return None, None

    for child in list(root):
        if child.tag is ET.Comment and child.text:
            match = re.match(r"^\s*assetId:([^,]+),\s*commitId:(\S+?)\s*$", child.text)
            if match:
                return match.group(1).strip(), match.group(2).strip()
    return None, None


def parse_svg_metadata(svg_bytes: bytes, extra_trusted_origins=()) -> dict:
    """Parse identity (assetId/assetCommit/link) + dimensions from a COPY of the
    SVG bytes via a real XML parser. Deliberately does NOT strip comments first
    (see module docstring: the 2026-08-27 P0 spike proved ElementTree doesn't
    need that, and stripping was the pre-existing embed-time bug). The CALLER is
    responsible for embedding the ORIGINAL bytes this was parsed from, unmodified
    -- this function only ever reads. The final assetId/assetCommit -- from
    EITHER the carrier or the legacy comment fallback -- is always validated
    against strict GUID/64-hex patterns before being trusted.

    `extra_trusted_origins` (from the repeatable --trust-origin CLI flag, zero
    or more, already validated and normalized by _validate_trust_origin) is
    trusted in ADDITION to DEFAULT_ASSET_LINK_ORIGINS when validating the
    embedded carrier's own origin -- never an origin merely found inside the
    SVG itself, which would defeat the allowlist's whole purpose.
    """
    allowed_origins = DEFAULT_ASSET_LINK_ORIGINS
    for origin in extra_trusted_origins:
        if origin not in allowed_origins:
            allowed_origins = allowed_origins + (origin,)

    result = {
        "asset_id": None,
        "asset_commit": None,
        "link": None,
        "width": None,
        "height": None,
    }

    root = None
    try:
        root = ET.fromstring(svg_bytes)
    except ET.ParseError:
        pass

    if root is not None:
        src = root.get(CARRIER_SRC_ATTR)
        version = root.get(CARRIER_VERSION_ATTR)
        if version == CARRIER_VERSION and src:
            carrier = parse_carrier_url(src, allowed_origins)
            if carrier is not None:
                result["asset_id"] = carrier["asset_id"]
                result["asset_commit"] = carrier["asset_commit"]
                result["link"] = src  # verbatim -- the exact bytes the server sent

        try:
            result["width"], result["height"] = svg_dimensions_points(root)
        except ValueError:
            pass

    if result["asset_id"] is None or result["asset_commit"] is None:
        legacy_asset_id, legacy_commit = _parse_legacy_comment_identity(svg_bytes)
        result["asset_id"] = result["asset_id"] or legacy_asset_id
        result["asset_commit"] = result["asset_commit"] or legacy_commit

    if result["asset_id"] is not None and not GUID_PATTERN.match(result["asset_id"]):
        result["asset_id"] = None
    if result["asset_commit"] is not None and not COMMIT_PATTERN.match(result["asset_commit"]):
        result["asset_commit"] = None
    # If either identity half got invalidated above, an already-captured `link`
    # (which requires BOTH to have parsed successfully via parse_carrier_url in
    # the first place) is still internally consistent -- but guard explicitly
    # against ever emitting a link whose assetId/commit didn't survive final
    # validation, for defense in depth against a future change to this function.
    if result["asset_id"] is None or result["asset_commit"] is None:
        result["link"] = None

    return result


EXTERNAL_RESOURCE_ERROR = "SVG resources must be embedded data URLs; external resources are not supported."
SVG_STYLE_TAG = "{http://www.w3.org/2000/svg}style"
XLINK_HREF = "{http://www.w3.org/1999/xlink}href"
CSS_URL_PATTERN = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE | re.DOTALL)


def _is_embedded_reference(reference: str) -> bool:
    reference = reference.strip()
    return not reference or reference.startswith("#") or reference[:5].lower() == "data:"


def require_embedded_resources(svg_bytes: bytes) -> None:
    """Allow only same-document fragments and data: URLs, whichever rasterizer runs."""
    try:
        root = ET.fromstring(svg_bytes)
    except ET.ParseError:
        raise ValueError("Invalid SVG XML; re-download the Grunt SVG.") from None
    for element in root.iter():
        for name in ("href", XLINK_HREF):
            if not _is_embedded_reference(element.get(name) or ""):
                raise ValueError(EXTERNAL_RESOURCE_ERROR)
        css = list(element.attrib.values())
        if element.tag == SVG_STYLE_TAG:
            css.append(element.text or "")
            if "@import" in (element.text or "").lower():
                raise ValueError(EXTERNAL_RESOURCE_ERROR)
        for text in css:
            if any(not _is_embedded_reference(match.group(2)) for match in CSS_URL_PATTERN.finditer(text)):
                raise ValueError(EXTERNAL_RESOURCE_ERROR)


def svg_to_png(svg_bytes: bytes, width: int = 2500) -> bytes:
    """Rasterize original bytes for the PNG fallback, allowing only embedded resources.

    resvg-py is a self-contained wheel on Windows, macOS and Linux.
    """
    require_embedded_resources(svg_bytes)
    try:
        import resvg_py
    except ImportError:
        raise ValueError("No SVG rasterizer for the PNG fallback. Install the skill's "
                         "requirements.txt, which includes resvg-py.") from None
    try:
        svg_text = svg_bytes.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("SVG must be UTF-8 encoded; re-download the Grunt SVG.") from None
    # dpi=96 resolves pt/in/cm sizes; resvg-py's default of 0 rejects them as invalid.
    return bytes(resvg_py.svg_to_bytes(svg_string=svg_text, width=width, dpi=96))


# ---------------------------------------------------------------------------
# Part numbering helpers
# ---------------------------------------------------------------------------

def _next_part_number(package, pattern: str, extension: str) -> int:
    """Find the next available part number for media files."""
    max_num = 0
    for part in package.iter_parts():
        pn = str(part.partname)
        if pattern in pn and pn.endswith(f".{extension}"):
            try:
                suffix = pn.split(pattern)[1]
                num = int(suffix.split(".")[0])
                if num > max_num:
                    max_num = num
            except (ValueError, IndexError):
                pass
    return max_num + 1


def _next_tag_number(package) -> int:
    """Find the next available tag part number."""
    max_num = 0
    for part in package.iter_parts():
        pn = str(part.partname)
        if "/tags/tag" in pn:
            try:
                num = int(pn.split("/tags/tag")[1].split(".")[0])
                if num > max_num:
                    max_num = num
            except (ValueError, IndexError):
                pass
    return max_num + 1


# ---------------------------------------------------------------------------
# Tag attachment
# ---------------------------------------------------------------------------

# The add-in's longest tag value (TagSynchronizerFactory.c_maxTagLength). Longer
# values are split as ChunkedTagAdapter.SetValue (ITagAdapter.cs) and
# grunt-io-pptxgen's chunkTagValue write them: "-<count>-<value>" cut into
# MAX_TAG_CHUNK_LENGTH pieces stored as KEY, KEY-1, KEY-2, ...
MAX_TAG_CHUNK_LENGTH = 5242800
NATIVE_PAYLOAD_TAGS = (("GRUNT-X-PAGEOBJECT", "pageObjectBase64"),
                       ("GRUNT-X-DATASERVICE", "dataServiceBase64"),
                       ("GRUNT-X-RESOURCES", "resourcesBase64"),
                       # The placed rectangle: lets the add-in detect a shape moved before its first native load.
                       ("GRUNT-X-SHAPEBOUNDS", "shapeBoundsBase64"))


def calculate_chunk_count(value: str, max_size: int = MAX_TAG_CHUNK_LENGTH) -> int:
    """Port of calculateChunkCount: the count's own digits are part of the
    chunked length, so find the digit count that agrees with its own result."""
    for digits in range(1, 20):
        count = -(-(len(value) + 2 + digits) // max_size)
        if len(str(count)) == digits:
            return count
    raise ValueError("Failed to calculate tag chunk count.")


def chunk_tag_value(key: str, value: str, max_size: int = MAX_TAG_CHUNK_LENGTH) -> dict:
    """Port of chunkTagValue: {KEY: value} when it fits, else the chunked pieces."""
    if len(value) <= max_size:
        return {key: value}
    rest = f"-{calculate_chunk_count(value, max_size)}-{value}"
    return {key if index == 0 else f"{key}-{index}": rest[start:start + max_size]
            for index, start in enumerate(range(0, len(rest), max_size))}


def add_tags_to_element(slide_part, nv_pr_element, tags_dict: dict) -> None:
    """
    Attach PowerPoint tags to a shape via OpenXML tag parts.

    Creates a /ppt/tags/tagN.xml part and links it to the shape through
    <p:custDataLst> inside the given <p:nvPr> element.
    """
    nsmap = {"p": P_NS, "r": R_NS}
    tag_lst = etree.Element(f"{{{P_NS}}}tagLst", nsmap=nsmap)
    for name, value in tags_dict.items():
        el = etree.SubElement(tag_lst, f"{{{P_NS}}}tag")
        el.set("name", name)
        el.set("val", value)

    tag_xml = etree.tostring(
        tag_lst, xml_declaration=True, encoding="UTF-8", standalone=True
    )

    tag_num = _next_tag_number(slide_part.package)
    tag_uri = PackURI(f"/ppt/tags/tag{tag_num}.xml")
    tag_part = Part(
        tag_uri, TAG_CONTENT_TYPE, blob=tag_xml, package=slide_part.package
    )

    r_id = slide_part.relate_to(tag_part, TAG_REL_TYPE)

    cust_data_lst = etree.SubElement(nv_pr_element, f"{{{P_NS}}}custDataLst")
    tags_ref = etree.SubElement(cust_data_lst, f"{{{P_NS}}}tags")
    tags_ref.set(f"{{{R_NS}}}id", r_id)


# ---------------------------------------------------------------------------
# Shape construction — matches Grunt add-in structure
# ---------------------------------------------------------------------------

def add_grunt_web_chart_shape(
    slide, slide_part, svg_bytes, png_bytes,
    left, top, width, height, shape_name, tags_dict
):
    """
    Add a Grunt chart as a <p:sp> shape with blipFill.

    Structure matches the Grunt add-in's native format:
    - <p:sp> (not <p:pic>)
    - <a:blipFill> inside <p:spPr> with PNG + asvg:svgBlip extension
    - <p:custDataLst> with tag reference
    - <a16:creationId> extension
    - <p:style> and <p:txBody>

    `svg_bytes` MUST be the exact original bytes read from disk -- this function
    performs no transformation on them, it only writes them into a new media part.
    """
    validate_ppt_svg(svg_bytes)
    package = slide_part.package

    # Add PNG as media part (fallback for older PowerPoint versions)
    png_num = _next_part_number(package, "/media/image", "png")
    png_uri = PackURI(f"/ppt/media/image{png_num}.png")
    png_part = Part(png_uri, "image/png", blob=png_bytes, package=package)
    png_r_id = slide_part.relate_to(png_part, RT.IMAGE)

    # Add SVG as media part (renders in modern PowerPoint / Microsoft 365) --
    # svg_bytes is embedded verbatim, byte-for-byte, exactly as downloaded.
    svg_num = _next_part_number(package, "/media/image", "svg")
    svg_uri = PackURI(f"/ppt/media/image{svg_num}.svg")
    svg_part = Part(svg_uri, SVG_CONTENT_TYPE, blob=svg_bytes, package=package)
    svg_r_id = slide_part.relate_to(svg_part, RT.IMAGE)

    # Find spTree and determine next shape ID
    sp_tree = slide._element.find(f".//{{{P_NS}}}spTree")
    existing_ids = []
    for el in sp_tree.iter():
        id_attr = el.get("id")
        if id_attr and id_attr.isdigit():
            existing_ids.append(int(id_attr))
    next_id = max(existing_ids, default=1) + 1

    creation_id = "{" + str(uuid.uuid4()).upper() + "}"

    # Build <p:sp>
    sp = etree.SubElement(sp_tree, f"{{{P_NS}}}sp")

    # --- nvSpPr (non-visual shape properties) ---
    nv_sp_pr = etree.SubElement(sp, f"{{{P_NS}}}nvSpPr")

    c_nv_pr = etree.SubElement(nv_sp_pr, f"{{{P_NS}}}cNvPr")
    c_nv_pr.set("id", str(next_id))
    c_nv_pr.set("name", shape_name)

    # Creation ID extension
    ext_lst_cnv = etree.SubElement(c_nv_pr, f"{{{A_NS}}}extLst")
    ext_cnv = etree.SubElement(ext_lst_cnv, f"{{{A_NS}}}ext")
    ext_cnv.set("uri", CREATION_ID_URI)
    creation_el = etree.SubElement(ext_cnv, f"{{{A16_NS}}}creationId")
    creation_el.set("id", creation_id)

    etree.SubElement(nv_sp_pr, f"{{{P_NS}}}cNvSpPr")

    nv_pr = etree.SubElement(nv_sp_pr, f"{{{P_NS}}}nvPr")

    # Attach Grunt web tags to this shape
    add_tags_to_element(slide_part, nv_pr, tags_dict)

    # --- spPr (shape properties) ---
    sp_pr = etree.SubElement(sp, f"{{{P_NS}}}spPr")

    # Transform (position and size in EMU)
    xfrm = etree.SubElement(sp_pr, f"{{{A_NS}}}xfrm")
    off = etree.SubElement(xfrm, f"{{{A_NS}}}off")
    off.set("x", str(left))
    off.set("y", str(top))
    ext_el = etree.SubElement(xfrm, f"{{{A_NS}}}ext")
    ext_el.set("cx", str(width))
    ext_el.set("cy", str(height))

    # Geometry (rectangle)
    prst_geom = etree.SubElement(sp_pr, f"{{{A_NS}}}prstGeom")
    prst_geom.set("prst", "rect")
    etree.SubElement(prst_geom, f"{{{A_NS}}}avLst")

    # BlipFill inside spPr — this is the key difference from <p:pic>
    blip_fill = etree.SubElement(sp_pr, f"{{{A_NS}}}blipFill")
    blip = etree.SubElement(blip_fill, f"{{{A_NS}}}blip")
    blip.set(f"{{{R_NS}}}embed", png_r_id)

    # SVG extension — CRITICAL: use svgBlip (not svgBlob!)
    ext_lst_blip = etree.SubElement(blip, f"{{{A_NS}}}extLst")
    ext_blip = etree.SubElement(ext_lst_blip, f"{{{A_NS}}}ext")
    ext_blip.set("uri", SVG_EXT_URI)
    svg_blip = etree.SubElement(ext_blip, f"{{{ASVG_NS}}}svgBlip")
    svg_blip.set(f"{{{R_NS}}}embed", svg_r_id)

    stretch = etree.SubElement(blip_fill, f"{{{A_NS}}}stretch")
    etree.SubElement(stretch, f"{{{A_NS}}}fillRect")

    # Line (no fill, matching real Grunt output)
    ln = etree.SubElement(sp_pr, f"{{{A_NS}}}ln")
    ln.set("w", "25400")
    ln.set("cap", "flat")
    ln.set("cmpd", "sng")
    ln.set("algn", "ctr")
    etree.SubElement(ln, f"{{{A_NS}}}noFill")
    prst_dash = etree.SubElement(ln, f"{{{A_NS}}}prstDash")
    prst_dash.set("val", "solid")

    # --- style ---
    style = etree.SubElement(sp, f"{{{P_NS}}}style")
    for ref_name, idx, clr_val in [
        ("lnRef", "2", "accent1"),
        ("fillRef", "1", "accent1"),
        ("effectRef", "0", "accent1"),
        ("fontRef", None, None),
    ]:
        ref = etree.SubElement(style, f"{{{A_NS}}}{ref_name}")
        if ref_name == "fontRef":
            ref.set("idx", "minor")
            sc = etree.SubElement(ref, f"{{{A_NS}}}schemeClr")
            sc.set("val", "lt1")
        else:
            ref.set("idx", idx)
            sc = etree.SubElement(ref, f"{{{A_NS}}}schemeClr")
            sc.set("val", clr_val)
            if ref_name == "lnRef":
                shade = etree.SubElement(sc, f"{{{A_NS}}}shade")
                shade.set("val", "15000")

    # --- txBody ---
    tx_body = etree.SubElement(sp, f"{{{P_NS}}}txBody")
    body_pr = etree.SubElement(tx_body, f"{{{A_NS}}}bodyPr")
    body_pr.set("rtlCol", "0")
    body_pr.set("anchor", "ctr")
    etree.SubElement(tx_body, f"{{{A_NS}}}lstStyle")
    p_el = etree.SubElement(tx_body, f"{{{A_NS}}}p")
    p_pr = etree.SubElement(p_el, f"{{{A_NS}}}pPr")
    p_pr.set("algn", "ctr")
    end_para = etree.SubElement(p_el, f"{{{A_NS}}}endParaRPr")
    end_para.set("lang", "en-US")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def _validate_trust_origin(value: str) -> str:
    """argparse `type=` callback for --trust-origin. Validates that `value` is
    a well-formed HTTPS origin -- scheme://host[:port], no userinfo, no path
    beyond an optional trailing slash, no query, no fragment, no whitespace or
    control characters -- and normalizes it to the same scheme://host[:port]
    shape parse_carrier_url's own allowlist membership check compares against
    (host/scheme lowercased via urlsplit, a port suffix only when one was
    explicit). Mirrors download_chart.py's own HTTPS-only, no-credentials,
    no-fragment rules exactly -- this is not a more permissive check for e.g.
    localhost; https is required unconditionally.

    Allowlist membership (here and in parse_carrier_url) is EXACT string
    equality, not semantic origin equivalence: `https://assets.grunt.io` and
    `https://assets.grunt.io:443` are different allowlist entries even though a
    browser would treat them as the same origin -- default-port folding is
    deliberately NOT implemented (fail-closed exact matching is this v1's
    accepted contract). An IDN/Unicode host must be given exactly as the
    carrier's own URL presents it; no punycode normalization is performed
    either.

    Raises ArgumentTypeError (argparse turns this into a clean CLI error, not
    a traceback) rather than silently accepting a malformed value or treating
    it as a no-op. Deliberately NEVER includes the candidate `value` itself in
    any error message -- unlike an origin, `value` could be an entire
    capability URL a caller pasted here by mistake (bearer token included),
    and echoing it back would leak that token to stderr. Every rejection below
    is a fixed, category-only message, mirroring this skill's existing
    token-redaction discipline elsewhere (see download_chart.py's
    `redact_url`/`fail`). For the same reason, `parsed.port` -- whose access
    can itself raise a raw ValueError for an out-of-range port, which argparse
    would otherwise report by quoting the original argv value verbatim -- is
    resolved inside this function's own protected block, never left to
    propagate past it."""
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise argparse.ArgumentTypeError(
            "--trust-origin must not contain whitespace or control characters."
        )

    try:
        parsed = urlsplit(value)
    except ValueError:
        raise argparse.ArgumentTypeError("--trust-origin is not a valid URL.")

    if parsed.scheme != "https":
        raise argparse.ArgumentTypeError(
            "--trust-origin must use https -- this mirrors the scripts' own "
            "HTTPS-only carrier validation, with no exception for localhost "
            "or any other host."
        )
    if not parsed.hostname:
        raise argparse.ArgumentTypeError("--trust-origin has no host.")
    if parsed.username is not None or parsed.password is not None:
        raise argparse.ArgumentTypeError("--trust-origin must not contain embedded credentials.")
    if parsed.path not in ("", "/"):
        raise argparse.ArgumentTypeError("--trust-origin must not contain a path.")
    if parsed.query:
        raise argparse.ArgumentTypeError("--trust-origin must not contain a query string.")
    if parsed.fragment:
        raise argparse.ArgumentTypeError("--trust-origin must not contain a fragment.")

    try:
        port = parsed.port
    except ValueError:
        raise argparse.ArgumentTypeError("--trust-origin has an invalid port.")

    # `port == 0` is a valid, distinct port value (falsy in Python, but NOT
    # "no port was given") -- comparing `is not None` (never bare truthiness)
    # is what keeps `--trust-origin https://host:0` from silently normalizing
    # down to `https://host`, which would incorrectly widen trust to the
    # default-port origin instead of the (unusual but distinct) `:0` origin
    # the caller actually typed.
    return f"{parsed.scheme}://{parsed.hostname}" + (f":{port}" if port is not None else "")


def _untrusted_origin(url, trusted_origins):
    """The origin of a well-formed asset link that lies outside `trusted_origins`, written the way
    --trust-origin takes it. None for a trusted origin, for anything that is not such a link, and for an
    origin --trust-origin would refuse, so an error never names a value the caller could not pass."""
    if not isinstance(url, str):
        return None
    try:
        parsed = urlsplit(url)
        origin = _validate_trust_origin(f"{parsed.scheme}://{parsed.netloc}")
    except (ValueError, argparse.ArgumentTypeError):
        return None
    if origin in trusted_origins or parse_carrier_url(url, (origin,)) is None:
        return None
    return origin


def _untrusted_origin_error(index, origin):
    """Names the origin, never the link: the link's query carries the bearer token."""
    return (f"Placement {index}: its asset link is on {origin}, which is not a trusted origin, so its shape "
            "would have no GRUNT-WEB-LINK tag (the permanent link to its Grunt asset). If you downloaded it from "
            f"that server on purpose (download_chart.py --trust-origin {origin}), pass --trust-origin {origin} "
            "to insert_chart.py too.")


def _beyond_slide(prs, left, top, width, height) -> bool:
    """Off-slide check in inches, shared by SVG and native placements. The tolerance
    absorbs float noise in exported bounds (e.g. y = -1e-05 pt at the slide edge)."""
    return (min(left, top) < -0.0001 or left + width > prs.slide_width / 914400 + 0.0001
            or top + height > prs.slide_height / 914400 + 0.0001)


def _prepare_native(prs, index, slide_index, path, allowed_origins):
    """One prepared shape per object of a download_chart.py --format pptx file, at its svgBounds."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
        objects = validate_native_placement(document)
    except ValueError as error:
        raise ValueError(f"Placement {index}: {error} Re-download with download_chart.py --format pptx.") from None
    asset_id, asset_commit = document["assetId"].lower(), document["projectCommitKey"]
    # The same trusted-origin and identity checks as an SVG carrier; otherwise omit the link.
    source = document.get("source")

    def link_on(origins):
        carrier = parse_carrier_url(source, origins) if isinstance(source, str) else None
        return source if carrier and (carrier["asset_id"], carrier["asset_commit"]) == (asset_id, asset_commit) else None

    link = link_on(allowed_origins)
    # A link that only its origin keeps out is a forgotten --trust-origin, not a missing link.
    origin = None if link else _untrusted_origin(source, allowed_origins)
    if origin and link_on((origin,)):
        raise ValueError(_untrusted_origin_error(index, origin))
    shapes = []
    for number, item in enumerate(objects, 1):
        points = [item["svgBounds"][key] for key in ("x", "y", "width", "height")]
        left, top, width, height = (value / 72 for value in points)
        if _beyond_slide(prs, left, top, width, height):
            raise ValueError(f"Placement {index}: object {number} extends beyond the slide. "
                             "Re-download it with an x/y/width/height inside the slide.")
        tags = {"GRUNT-PAGEOBJECT": item["pageObjectKey"]}
        for tag, field in NATIVE_PAYLOAD_TAGS:
            if item.get(field) is not None:
                tags.update(chunk_tag_value(tag, item[field]))
        if item.get("renderHash") is not None:
            tags["GRUNT-RENDERHASH"] = item["renderHash"]
        tags.update({"GRUNT-WEB-ASSETID": asset_id, "GRUNT-WEB-ASSETCOMMIT": asset_commit})
        if link:
            tags["GRUNT-WEB-LINK"] = link
        inches = dict(zip(("left", "top", "width", "height"), (round(v, 4) for v in (left, top, width, height))))
        info = {"slide": slide_index, "asset_id": asset_id, "asset_commit": asset_commit, "native": True,
                "page_object_key": item["pageObjectKey"].lower(), "object_type": item["objectType"],
                "shape_name": f"Grunt object {asset_id}", "web_link_tag_written": bool(link),
                "position": f'{inches["left"]}" x {inches["top"]}"', "size": f'{inches["width"]}" x {inches["height"]}"',
                "placement_inches": inches}
        if not link:
            info["warning"] = "No GRUNT-WEB-LINK tag: the saved source is absent, untrusted or for another asset version."
        # Points to EMU exactly (12700 per point), never through rounded inches.
        shapes.append((item["svg"].encode("utf-8"), tags, info, tuple(round(v * 12700) for v in points)))
    return shapes


def _prepare_agenda(prs, index, path):
    """One prepared shape per agenda object of an agenda_placement.py download file, each on its own slide."""
    again = "Run agenda_placement.py outline on this deck, call create_agenda_placement again and download it."
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
        objects = validate_agenda_placement(document)
    except ValueError as error:
        raise ValueError(f"Placement {index}: {error} Download it again with agenda_placement.py download.") from None
    state, deck = deck_state(prs), document["deck"]
    if state["agenda_slides"]:
        raise ValueError(f"Placement {index}: {existing_agenda_error(state['agenda_slides'])}")
    # Every agenda object lists the chapters by the deck's slide order, so the drawings are only right for the
    # slides they were drawn for. Other edits to the deck do not matter.
    same_size = all(abs(deck[name] - state[key]) < 0.01 for name, key in (("slideWidth", "slide_width"),
                                                                        ("slideHeight", "slide_height")))
    if deck["slideCount"] != state["slide_count"] or not same_size:
        raise ValueError(f"Placement {index}: the agenda was drawn for {deck['slideCount']} slides of "
                         f"{deck['slideWidth']:g} x {deck['slideHeight']:g} pt, and this deck has "
                         f"{state['slide_count']} of {state['slide_width']:g} x {state['slide_height']:g} pt. " + again)
    if deck.get("fingerprint") is not None and deck["fingerprint"] != state["fingerprint"]:
        raise ValueError(f"Placement {index}: the deck's slides were added, removed, reordered, hidden or shown "
                         "since the agenda was drawn, so its chapter lists no longer match. " + again)
    shapes = []
    for item in sorted(objects, key=lambda item: item["slideNumber"]):
        points = [item["svgBounds"][key] for key in ("x", "y", "width", "height")]
        left, top, width, height = (value / 72 for value in points)
        if _beyond_slide(prs, left, top, width, height):
            raise ValueError(f"Placement {index}: the agenda on slide {item['slideNumber']} extends beyond the "
                             "slide. Call create_agenda_placement again with bounds inside the slide.")
        # The add-in's own object tags only: an agenda has no asset, so no GRUNT-WEB-* tag may name one.
        tags = {"GRUNT-PAGEOBJECT": item["pageObjectKey"]}
        for tag, field in NATIVE_PAYLOAD_TAGS:
            if item.get(field) is not None and tag != "GRUNT-X-DATASERVICE":
                tags.update(chunk_tag_value(tag, item[field]))
        inches = dict(zip(("left", "top", "width", "height"), (round(v, 4) for v in (left, top, width, height))))
        key = item["pageObjectKey"].lower()
        info = {"slide": item["slideNumber"] - 1, "agenda": True, "kind": item["kind"], "number": item.get("number"),
                "page_object_key": key, "object_type": item["objectType"], "shape_name": f"Grunt object {key}",
                "position": f'{inches["left"]}" x {inches["top"]}"', "size": f'{inches["width"]}" x {inches["height"]}"',
                "placement_inches": inches}
        shapes.append((item["svg"].encode("utf-8"), tags, info, tuple(round(v * 12700) for v in points)))
    return shapes


def _deck_native_objects(prs):
    """(slide, page object key, asset id, placed with other objects) of the native shapes already in the
    deck. Several native shapes of one asset on one slide are one placement, such as a chart and its legend.
    A shape the add-in created, such as a legend added there, has no asset ID, and only its serialized
    payload names its chart. So when its slide holds more than one native object key, every native object
    there counts as placed with others."""
    found = []
    for slide_index, slide in enumerate(prs.slides):
        for shape in slide._element.iter(f"{{{P_NS}}}sp", f"{{{P_NS}}}pic"):
            tags = {}
            for ref in shape.iter(f"{{{P_NS}}}tags"):
                rel_id = ref.get(f"{{{R_NS}}}id")
                if rel_id in slide.part.rels:
                    tags.update((tag.get("name", "").upper(), tag.get("val", ""))
                                for tag in parse_xml(slide.part.related_part(rel_id).blob).iter(f"{{{P_NS}}}tag"))
            if tags.get("GRUNT-PAGEOBJECT"):
                found.append((slide_index, tags["GRUNT-PAGEOBJECT"].lower(), tags.get("GRUNT-WEB-ASSETID", "").lower()))
    # A copy the add-in re-keyed keeps its original's GRUNT-PAGEOBJECT, so count each key once per slide.
    found = list(dict.fromkeys(found))
    per_slide = Counter(slide for slide, _ in {(slide, key) for slide, key, _ in found})
    per_asset = Counter((slide, asset_id) for slide, _, asset_id in found if asset_id)
    unknown = {slide for slide, _, asset_id in found if not asset_id}
    return [(slide, key, asset_id, per_asset[slide, asset_id] > 1 or (slide in unknown and per_slide[slide] > 1))
            for slide, key, asset_id in found]


def _already_placed(index, asset_id, slide, earlier_asset_id):
    """The start of the error for a native object whose key is already on `slide`."""
    if earlier_asset_id == asset_id:
        return f"Placement {index}: asset {asset_id} is already placed on slide {slide + 1}."
    if not earlier_asset_id:
        return f"Placement {index}: asset {asset_id} shares object keys with a Grunt object on slide {slide + 1}."
    return (f"Placement {index}: asset {asset_id} has the object keys of asset {earlier_asset_id}, already placed "
            f"on slide {slide + 1} (a duplicated asset keeps its original's keys).")


def insert_charts(pptx, output, placements, *, base_dir=Path('.'), trusted_origins=(),
                  revision_policy="pinned", fit="contain", preview_dir=None):
    """Preflight the deck's placeholders and the whole manifest, then load/save once. SVGs remain
    byte-identical."""
    if not isinstance(placements, list) or not placements:
        raise ValueError("Manifest must be a non-empty JSON array of placements.")
    if revision_policy not in ("pinned", "latest"):
        raise ValueError("revision_policy must be 'pinned' or 'latest'.")
    prs = Presentation(pptx)
    # PowerPoint draws these elsewhere than LibreOffice and python-pptx, so only this check catches them.
    problems = placeholder_geometry_problems(pptx)
    if problems:
        raise ValueError(placeholder_geometry_report(problems))
    prepared = []
    allowed = {"svg", "slide", "left", "top", "width", "height", "asset_id", "asset_commit", "fit"}
    required = {"svg", "slide", "left", "top", "width", "height"}
    allowed_origins = DEFAULT_ASSET_LINK_ORIGINS + tuple(trusted_origins)
    placed = {}  # page object key -> (first slide, asset id) of native objects, the input deck's included
    on_slides = {}  # (slide, page object key) -> asset id
    assets = {}  # asset id -> first slide of its native objects
    with_others = set()  # keys of objects placed together with others, such as a chart and its legend
    assets_with_others = set()  # asset ids of those objects, so that a version with new keys still counts
    once_per_deck = (" An asset with several objects (such as a chart and its separate legend) appears once per "
                     "deck, counting its other versions and duplicates; create a new asset for each further copy.")
    for slide_index, key, asset_id, together in _deck_native_objects(prs):
        placed.setdefault(key, (slide_index, asset_id))
        on_slides[slide_index, key] = asset_id
        if together:
            with_others.add(key)
        if asset_id:
            assets.setdefault(asset_id, slide_index)
            if together:
                assets_with_others.add(asset_id)
    agenda_entries = 0
    for index, placement in enumerate(placements):
        if isinstance(placement, dict) and "agenda" in placement:
            if set(placement) != {"agenda"} or not isinstance(placement["agenda"], str) or not placement["agenda"]:
                raise ValueError(f"Placement {index}: an agenda placement takes only agenda, a local file path; "
                                 "its slides and rectangle come from the downloaded file.")
            agenda_entries += 1
            if agenda_entries > 1:
                raise ValueError(f"Placement {index}: a deck has one Grunt agenda, so a manifest takes one agenda "
                                 "placement. Put every chapter and table of contents in one create_agenda_placement call.")
            prepared.extend(_prepare_agenda(prs, index, Path(base_dir) / placement["agenda"]))
            continue
        native = isinstance(placement, dict) and "pptx" in placement
        if native and set(placement) != {"pptx", "slide"}:
            raise ValueError(f"Placement {index}: a native placement takes only pptx and slide; its rectangle comes "
                             "from the downloaded file. Re-download at another x/y/width/height to move or resize it.")
        if not native and (not isinstance(placement, dict) or set(placement) - allowed or required - set(placement)):
            raise ValueError(f"Placement {index}: expected svg, slide, left, top, width, height; "
                             "optional asset_id, asset_commit, fit. Unknown fields are not accepted.")
        slide_index = placement["slide"]
        if isinstance(slide_index, bool) or not isinstance(slide_index, int) or not 0 <= slide_index < len(prs.slides):
            raise ValueError(f"Placement {index}: slide index must be between 0 and {len(prs.slides) - 1}.")
        if native:
            if not isinstance(placement["pptx"], str) or not placement["pptx"]:
                raise ValueError(f"Placement {index}: pptx must be a local file path.")
            shapes = _prepare_native(prs, index, slide_index, Path(base_dir) / placement["pptx"], allowed_origins)
            # On load the add-in re-keys a repeated object. A repeated legend stays with the first chart on the
            # same slide; on another slide it moves to the legend-less chart nearest the original, which can be
            # another asset's. A new legend beside a re-keyed chart loses it. So a slide holds each object once,
            # and an asset placed with several objects appears once per deck, the input deck's objects included.
            together, asset_id = len(shapes) > 1, shapes[0][2]["asset_id"]
            if asset_id in assets and (together or asset_id in assets_with_others):
                raise ValueError(_already_placed(index, asset_id, assets[asset_id], asset_id) + once_per_deck)
            for *_, info, _ in shapes:
                key = info["page_object_key"]
                if (slide_index, key) in on_slides:
                    raise ValueError(_already_placed(index, asset_id, slide_index, on_slides[slide_index, key])
                                     + " Place an asset once per slide; create a new asset for a second copy "
                                     "on the same slide.")
                if key in placed and (together or key in with_others):
                    raise ValueError(_already_placed(index, asset_id, *placed[key]) + once_per_deck)
                placed.setdefault(key, (slide_index, asset_id))
                on_slides[slide_index, key] = asset_id
                if together:
                    with_others.add(key)
            assets.setdefault(asset_id, slide_index)
            if together:
                assets_with_others.add(asset_id)
            prepared.extend(shapes)
            continue
        if not isinstance(placement["svg"], str) or not placement["svg"]:
            raise ValueError(f"Placement {index}: svg must be a local file path.")
        svg_path = Path(base_dir) / placement["svg"]
        svg_bytes = svg_path.read_bytes()
        root = validate_ppt_svg(svg_bytes)
        metadata = parse_svg_metadata(svg_bytes, tuple(trusted_origins))
        has_override = "asset_id" in placement or "asset_commit" in placement
        if has_override and not {"asset_id", "asset_commit"} <= placement.keys():
            raise ValueError(f"Placement {index}: asset_id and asset_commit overrides must be supplied together.")
        # Overrides omit the link on purpose; otherwise a carrier kept out only by its origin stops the batch.
        if not has_override and not metadata["link"]:
            origin = _untrusted_origin(root.get(CARRIER_SRC_ATTR), allowed_origins)
            if origin and parse_svg_metadata(svg_bytes, tuple(trusted_origins) + (origin,))["link"]:
                raise ValueError(_untrusted_origin_error(index, origin))
        asset_id = placement["asset_id"] if has_override else metadata["asset_id"]
        asset_commit = placement["asset_commit"] if has_override else metadata["asset_commit"]
        if not isinstance(asset_id, str) or not GUID_PATTERN.fullmatch(asset_id):
            raise ValueError(f"Placement {index}: asset_id must be a well-formed GUID. Re-download with download_chart.py.")
        if not isinstance(asset_commit, str) or not COMMIT_PATTERN.fullmatch(asset_commit):
            raise ValueError(f"Placement {index}: asset_commit must be 64 hex characters. Re-download with download_chart.py.")
        link = None if has_override else metadata["link"]
        left, top, width, height = fit_placement(root, *(placement[key] for key in ("left", "top", "width", "height")),
                                                fit=placement.get("fit", fit))
        if _beyond_slide(prs, left, top, width, height):
            raise ValueError(f"Placement {index}: SVG extends beyond the slide. Adjust its position or size.")
        tags = {"GRUNT-WEB-ASSETID": asset_id, "GRUNT-WEB-ASSETCOMMIT": asset_commit,
                "GRUNT-WEB-REVISION-POLICY": revision_policy}
        if link:
            tags["GRUNT-WEB-LINK"] = link
        info = {"slide": slide_index, "asset_id": asset_id, "asset_commit": asset_commit,
                "shape_name": f"Grunt object {asset_id}", "web_link_tag_written": bool(link),
                "position": f'{left}" x {top}"', "size": f'{width}" x {height}"',
                "placement_inches": {"left": left, "top": top, "width": width, "height": height},
                "svg_viewport_px": list(svg_viewport(root)), "aspect_ratio_preserved": True}
        if not link:
            info["warning"] = "No GRUNT-WEB-LINK tag: carrier is absent, untrusted or manually overridden."
        prepared.append((svg_bytes, tags, info, tuple(Inches(v) for v in (left, top, width, height))))

    # Preflight every item before rasterizing or writing any output. Cache reused SVGs.
    rasters = {}
    previews = []
    for svg_bytes, tags, info, rectangle in prepared:
        if svg_bytes not in rasters:
            rasters[svg_bytes] = svg_to_png(svg_bytes)
        position = info["placement_inches"]
        slide = prs.slides[info["slide"]]
        add_grunt_web_chart_shape(slide, slide.part, svg_bytes, rasters[svg_bytes], *rectangle,
                                 info["shape_name"], tags)
        if preview_dir:
            previews.append(svg_to_png(svg_bytes, max(1, round(position["width"] * 144))))

    result = {"status": "ok", "output": str(output), "inserted": len(prepared),
              "placements": [item[2] for item in prepared]}
    if len(prepared) == 1:
        result.update(prepared[0][2])
    if revision_policy == "latest" and any(item[2].get("native") for item in prepared):
        result["note"] = "--revision-policy applies only to SVG placements; native shapes are snapshots of their commit."
    if preview_dir:
        result["preview_note"] = "144 dpi asset previews. Render the assembled PPTX separately in the target application."

    # Complete requested previews before committing the deck, including input == output.
    output_path = Path(output)
    descriptor, temporary = tempfile.mkstemp(suffix=".pptx", dir=output_path.resolve().parent)
    os.close(descriptor)
    try:
        prs.save(temporary)
        if preview_dir:
            directory = Path(preview_dir)
            directory.mkdir(parents=True, exist_ok=True)
            for index, preview in enumerate(previews):
                (directory / f"placement-{index + 1:03d}.png").write_bytes(preview)
            (directory / "placements.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        os.replace(temporary, output_path)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return result


def main():
    parser = argparse.ArgumentParser(
        description="Insert a Grunt web chart SVG into a PowerPoint file"
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--svg", help="Path to one plain Grunt SVG")
    source.add_argument("--manifest", help="JSON array of SVG, native ({\"pptx\": FILE, \"slide\": N}) and agenda "
                                           "({\"agenda\": FILE}) placements; loads and saves the PPTX once")
    parser.add_argument("--fit", choices=("contain", "exact"), default="contain")
    parser.add_argument("--preview-dir", help="Optional final-size PNG previews at 144 dpi and token-free diagnostics")
    parser.add_argument("--pptx", required=True, help="Path to input PPTX")
    parser.add_argument("--output", required=True, help="Path to output PPTX")
    parser.add_argument("--revision-policy", choices=("pinned", "latest"), default="pinned",
                        help="pinned imports the saved version (default); latest adopts the latest version at first native import")
    parser.add_argument(
        "--slide", type=int, default=0, help="Slide index, 0-based (default: 0)"
    )
    parser.add_argument(
        "--left", type=float, default=1.0, help="Left position in inches (default: 1.0)"
    )
    parser.add_argument(
        "--top", type=float, default=1.0, help="Top position in inches (default: 1.0)"
    )
    parser.add_argument(
        "--width", type=float, default=8.0, help="Width in inches (default: 8.0)"
    )
    parser.add_argument(
        "--height", type=float, default=4.5, help="Height in inches (default: 4.5)"
    )
    parser.add_argument(
        "--asset-id", default=None,
        help="Override: Grunt asset ID (must be a well-formed GUID). Normally "
        "auto-derived from the SVG's own data-grunt-src carrier attribute -- "
        "only pass this if the SVG has no carrier and no legacy identity comment.",
    )
    parser.add_argument(
        "--asset-commit", default=None,
        help="Override: Grunt asset commit (must be 64 hex characters). Same "
        "caveat as --asset-id.",
    )
    parser.add_argument(
        "--trust-origin", action="append", default=[], dest="trust_origin",
        type=_validate_trust_origin, metavar="ORIGIN",
        help=(
            "Additional HTTPS origin to trust for asset links (an SVG's "
            "data-grunt-src carrier or a native placement's saved source), in "
            "ADDITION to the built-in default (https://assets.grunt.io). "
            "Repeatable; pass the same origins as to download_chart.py. Origins "
            "are not secrets, so this is safe on the command line -- e.g. "
            "against a local capability server: --trust-origin "
            "https://localhost:7299. Without it, a placement whose link is on "
            "any other origin stops the batch with an error naming that origin, "
            "and nothing is written. Matching is EXACT (e.g. "
            "https://assets.grunt.io:443 is a different entry than the default, "
            "fail-closed); give an IDN/Unicode host exactly as the carrier "
            "presents it."
        ),
    )
    args = parser.parse_args()

    if args.manifest:
        if args.asset_id or args.asset_commit:
            parser.error("Identity overrides belong in each manifest item, not global CLI flags.")
        manifest_path = Path(args.manifest)
        placements = json.loads(manifest_path.read_text(encoding="utf-8"))
        base_dir = manifest_path.parent
    else:
        placements = [{"svg": args.svg, "slide": args.slide, "left": args.left, "top": args.top,
                       "width": args.width, "height": args.height}]
        if args.asset_id is not None:
            placements[0]["asset_id"] = args.asset_id
        if args.asset_commit is not None:
            placements[0]["asset_commit"] = args.asset_commit
        base_dir = Path.cwd()
    try:
        result = insert_charts(args.pptx, args.output, placements, base_dir=base_dir,
                               trusted_origins=args.trust_origin, revision_policy=args.revision_policy,
                               fit=args.fit, preview_dir=args.preview_dir)
    except (ValueError, OSError) as error:
        parser.exit(1, f"ERROR: {error}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
