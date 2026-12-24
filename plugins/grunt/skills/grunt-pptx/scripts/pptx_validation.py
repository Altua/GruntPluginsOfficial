"""PowerPoint export preflight. Reads SVG without changing the bytes embedded in PPTX, and
finds placeholders that PowerPoint draws away from their layout. Standard library only."""
import base64
import binascii
import math
import posixpath
import re
import xml.etree.ElementTree as ET
import zipfile

SVG_NS = "http://www.w3.org/2000/svg"
GUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\Z")
LOWERCASE_COMMIT = re.compile(r"[0-9a-f]{64}\Z")
NATIVE_BOUNDS = ("x", "y", "width", "height")
NATIVE_OPTIONAL_PAYLOADS = ("dataServiceBase64", "resourcesBase64", "shapeBoundsBase64")
# The add-in's hash of its own drawing of an object (GRUNT-RENDERHASH). It is only compared for equality.
RENDER_HASH = re.compile(r"[0-9A-Za-z-]{1,100}\Z")

P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
MC_ALTERNATE_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
PLACEHOLDER_SHAPES = frozenset(f"{{{P_NS}}}{name}" for name in ("sp", "pic", "graphicFrame"))
PLACEHOLDER_GEOMETRY_ADVICE = (
    "A placeholder takes its position and size from its layout only while it has no <a:xfrm> of its own. "
    "PowerPoint reads a position left out of that <a:xfrm> as the slide's top-left corner and a size left out "
    "as zero; LibreOffice and python-pptx take both from the layout, so a LibreOffice render and a python-pptx "
    "readback can look right. python-pptx writes such an <a:xfrm> when only some of a placeholder's left, top, "
    "width and height are set, or only its rotation. A placeholder in an mc:AlternateContent is listed when any of "
    "its branches has such an <a:xfrm>, because the branch PowerPoint draws depends on the extensions its version "
    "knows. Fix: set all four together, or delete the placeholder's "
    "<a:xfrm> so that the layout's position and size apply again.")


def validate_ppt_svg(svg_bytes):
    if b"<!DOCTYPE" in svg_bytes.upper() or b"<!ENTITY" in svg_bytes.upper():
        raise ValueError("SVG declarations/entities are not supported; download a plain Grunt SVG.")
    try:
        root = ET.fromstring(svg_bytes)
    except ET.ParseError:
        raise ValueError("Invalid SVG XML; re-download the Grunt SVG.") from None
    if root.tag != f"{{{SVG_NS}}}svg":
        raise ValueError("Expected a standalone SVG document.")
    if (root.get("data-grunt-scope") is not None or any(
            "data-grunt-scope" in (element.text or "")
            for element in root.iter(f"{{{SVG_NS}}}style"))):
        raise ValueError(
            "Browser snapshot SVG cannot be inserted into PowerPoint: scoped CSS can lose text "
            "size and color in slide renderers. Do not use export_asset(format='svg') for PPTX. "
            "Download the plain SVG from the asset capability URL with width and height using "
            "download_chart.py. Keep the original bytes; do not strip CSS selectors to bypass this check.")
    if any(True for _ in root.iter(f"{{{SVG_NS}}}foreignObject")):
        raise ValueError("HTML inside SVG is not supported by PowerPoint; download a plain Grunt SVG.")
    return root


# A Grunt SVG states its size in points: with the unit, or without one from a service that predates it.
_POINTS_PER_UNIT = {"": 1.0, "pt": 1.0, "px": 0.75, "in": 72.0, "cm": 72 / 2.54, "mm": 72 / 25.4, "pc": 12.0}
_LENGTH = re.compile(r"\s*\+?(\d*\.?\d+(?:[eE][+-]?\d+)?)\s*(pt|px|in|cm|mm|pc)?\s*")


def svg_dimensions_points(root):
    """Width and height of a Grunt SVG in points; one of them is one slide point. A number without a unit is
    points, as Grunt writes it, and pt, px, in, cm, mm and pc convert. A missing or relative side comes from
    the viewBox's aspect ratio. The pptx and slides helpers both size an SVG with this."""
    def points(value):
        match = _LENGTH.fullmatch(value or "")
        return float(match.group(1)) * _POINTS_PER_UNIT[match.group(2) or ""] if match else None

    def usable(value):
        return value is not None and math.isfinite(value) and value > 0

    width, height = points(root.get("width")), points(root.get("height"))
    if usable(width) and usable(height):
        return width, height
    try:
        box = [float(value) for value in re.split(r"[\s,]+", (root.get("viewBox") or "").strip())]
    except ValueError:
        box = []
    if len(box) != 4 or not (usable(box[2]) and usable(box[3])):
        raise ValueError("SVG needs absolute width/height or a valid viewBox for slide sizing.")
    if usable(width):
        return width, width * box[3] / box[2]
    if usable(height):
        return height * box[2] / box[3], height
    return box[2], box[3]


def svg_viewport(root):
    """The same size in CSS px, 96 to the inch."""
    width, height = svg_dimensions_points(root)
    return width * 96 / 72, height * 96 / 72


def fit_placement(root, left, top, width, height, fit="contain"):
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
               for v in (left, top, width, height)) or min(left, top) < 0 or min(width, height) <= 0:
        raise ValueError("Slide positions must be finite and non-negative; width and height must be positive inches.")
    source_width, source_height = svg_viewport(root)
    scale = min(width / source_width, height / source_height)
    actual_width, actual_height = source_width * scale, source_height * scale
    if fit == "exact":
        if abs(width / height / (source_width / source_height) - 1) > 0.001:
            raise ValueError("Placement would distort the SVG. Use fit='contain' or export it at the target aspect ratio.")
        return left, top, width, height
    if fit != "contain":
        raise ValueError("fit must be 'contain' or 'exact'.")
    return left + (width - actual_width) / 2, top + (height - actual_height) / 2, actual_width, actual_height


def _is_base64(value):
    if not isinstance(value, str) or not value:
        return False
    try:
        base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        return False
    return True


def validate_native_placement(document):
    """Check a native placement (the links.pptx response) and return its objects.

    Errors never quote values: the payloads are the customer's full chart model.
    Unknown fields are ignored so a newer server's response stays readable.
    """
    if (not isinstance(document, dict) or type(document.get("schemaVersion")) is not int
            or document["schemaVersion"] != 1):
        raise ValueError("Native placement must be schemaVersion 1.")
    if not isinstance(document.get("assetId"), str) or not GUID.match(document["assetId"]):
        raise ValueError("Native placement assetId must be a GUID.")
    if not isinstance(document.get("projectCommitKey"), str) or not LOWERCASE_COMMIT.match(document["projectCommitKey"]):
        raise ValueError("Native placement projectCommitKey must be 64 lowercase hex characters.")
    objects = document.get("objects")
    if not isinstance(objects, list) or not objects:
        raise ValueError("Native placement must contain at least one object.")
    keys = set()
    for number, item in enumerate(objects, 1):
        _validate_native_object(f"Native object {number}", item, keys)
        render_hash = item.get("renderHash")
        if render_hash is not None and not (isinstance(render_hash, str) and RENDER_HASH.match(render_hash)):
            raise ValueError(f"Native object {number}: renderHash must be letters, digits and hyphens when present.")
    return objects


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _validate_native_object(where, item, keys):
    """One object of a native placement: its key (added to `keys`), type, drawing, rectangle and payloads."""
    if not isinstance(item, dict):
        raise ValueError(f"{where} is not a JSON object.")
    key = item.get("pageObjectKey")
    if not isinstance(key, str) or not GUID.match(key) or key.lower() in keys:
        raise ValueError(f"{where}: pageObjectKey must be a unique GUID.")
    keys.add(key.lower())
    if not isinstance(item.get("objectType"), str) or not item["objectType"].strip():
        raise ValueError(f"{where}: objectType must be a non-empty string.")
    if not isinstance(item.get("svg"), str):
        raise ValueError(f"{where}: svg must be a string.")
    try:
        validate_ppt_svg(item["svg"].encode("utf-8"))
    except UnicodeEncodeError:
        raise ValueError(f"{where}: svg is not valid UTF-8 text.") from None
    except ValueError as error:
        raise ValueError(f"{where}: {error}") from None
    bounds = item.get("svgBounds")
    if (not isinstance(bounds, dict) or not all(_is_number(bounds.get(name)) for name in NATIVE_BOUNDS)
            or min(bounds["width"], bounds["height"]) <= 0):
        raise ValueError(f"{where}: svgBounds needs finite x and y and a positive width and height, in points.")
    if not _is_base64(item.get("pageObjectBase64")):
        raise ValueError(f"{where}: pageObjectBase64 must be non-empty base64.")
    for name in NATIVE_OPTIONAL_PAYLOADS:
        if item.get(name) is not None and not _is_base64(item[name]):
            raise ValueError(f"{where}: {name} must be non-empty base64 when present.")


AGENDA_KINDS = ("chapter", "tableOfContents")
DECK_FINGERPRINT = re.compile(r"[0-9a-f]{64}\Z")


def validate_agenda_placement(document):
    """Check an agenda placement (what create_agenda_placement's link serves) and return its objects.

    An agenda placement is a deck's whole Grunt agenda: one object per agenda slide, each drawn for the deck's
    slide order when the placement was made. Errors never quote values: the payloads hold the chapter titles.
    Unknown fields are ignored so a newer server's response stays readable.
    """
    if (not isinstance(document, dict) or type(document.get("schemaVersion")) is not int
            or document["schemaVersion"] != 1 or document.get("kind") != "agenda"):
        raise ValueError("Agenda placement must be schemaVersion 1 of kind agenda.")
    deck = document.get("deck")
    if (not isinstance(deck, dict) or type(deck.get("slideCount")) is not int or deck["slideCount"] < 1
            or not all(_is_number(deck.get(name)) and deck[name] > 0 for name in ("slideWidth", "slideHeight"))):
        raise ValueError("Agenda placement deck needs a slideCount and a slideWidth and slideHeight in points.")
    fingerprint = deck.get("fingerprint")
    if fingerprint is not None and (not isinstance(fingerprint, str) or not DECK_FINGERPRINT.match(fingerprint)):
        raise ValueError("Agenda placement deck fingerprint must be 64 lowercase hex characters when present.")
    objects = document.get("objects")
    if not isinstance(objects, list) or not objects:
        raise ValueError("Agenda placement must contain at least one object.")
    keys, slides = set(), set()
    for number, item in enumerate(objects, 1):
        where = f"Agenda object {number}"
        _validate_native_object(where, item, keys)
        slide = item.get("slideNumber")
        if type(slide) is not int or not 1 <= slide <= deck["slideCount"] or slide in slides:
            raise ValueError(f"{where}: slideNumber must be a slide of the deck that no other agenda object is on.")
        slides.add(slide)
        if item.get("kind") not in AGENDA_KINDS:
            raise ValueError(f"{where}: kind must be chapter or tableOfContents.")
        if item.get("number") is not None and not isinstance(item["number"], str):
            raise ValueError(f"{where}: number must be text when present.")
        # Grunt cannot draw an agenda object without the agenda master, which travels in its resources.
        if not _is_base64(item.get("resourcesBase64")):
            raise ValueError(f"{where}: resourcesBase64 must be non-empty base64.")
    return objects


def _part_xml(archive, name):
    data = archive.read(name)
    if b"<!DOCTYPE" in data:
        raise ValueError(f"{name} declares a DOCTYPE, which PowerPoint never writes.")
    return ET.fromstring(data)


def _slides_in_order(archive):
    """The deck's slide parts, in the order PowerPoint shows the slides."""
    presentation = _part_xml(archive, "ppt/presentation.xml")
    targets = {rel.get("Id"): rel.get("Target", "") for rel in _part_xml(archive, "ppt/_rels/presentation.xml.rels")
               if rel.get("TargetMode") != "External"}
    parts = []
    for slide in presentation.iter(f"{{{P_NS}}}sldId"):
        target = targets.get(slide.get(f"{{{R_NS}}}id"))
        if target:
            parts.append(target[1:] if target.startswith("/") else posixpath.normpath(posixpath.join("ppt", target)))
    return parts


def _placeholders(element, alternate=False):
    """Placeholder shapes in document order, each with whether it is in an mc:AlternateContent.

    Every mc:Choice and the mc:Fallback are included: which one PowerPoint draws depends on the extensions
    its version knows, so none of them can be left out as the one it never uses.
    """
    for child in element:
        if child.tag in PLACEHOLDER_SHAPES and child.find(f"*/{{{P_NS}}}nvPr/{{{P_NS}}}ph") is not None:
            yield child, alternate
        else:
            yield from _placeholders(child, alternate or child.tag == MC_ALTERNATE_CONTENT)


def _geometry_faults(xfrm):
    faults = [] if xfrm.find(f"{{{A_NS}}}off") is not None else ["no position"]
    size = xfrm.find(f"{{{A_NS}}}ext")
    if size is None:
        return faults + ["no size"]
    for label, attribute in (("width", "cx"), ("height", "cy")):
        try:
            value = int(size.get(attribute))
        except (TypeError, ValueError):
            faults.append(f"no {label}")
            continue
        if value <= 0:
            faults.append(f"{label} 0")
    return faults


def placeholder_geometry_problems(pptx):
    """One line per placeholder whose own <a:xfrm> leaves out part of its position or size, or makes it zero.

    Each line names the slide (1-based, in deck order), the shape and its placeholder idx, and says when the
    shape is in an mc:AlternateContent, whose branches are all checked and listed once per distinct problem;
    see PLACEHOLDER_GEOMETRY_ADVICE for what PowerPoint does with them and the fix. A placeholder without an
    <a:xfrm> of its own takes its layout's position and size, and is fine. Unreadable decks raise ValueError.
    """
    problems = []
    try:
        with zipfile.ZipFile(pptx) as archive:
            for number, part in enumerate(_slides_in_order(archive), 1):
                for shape, alternate in _placeholders(_part_xml(archive, part)):
                    xfrm = shape.find(f"{{{P_NS}}}spPr/{{{A_NS}}}xfrm")
                    if xfrm is None:
                        xfrm = shape.find(f"{{{P_NS}}}xfrm")  # a graphic frame's own transform
                    faults = [] if xfrm is None else _geometry_faults(xfrm)
                    if faults:
                        properties = shape.find(f"*/{{{P_NS}}}cNvPr")
                        name = " ".join(((properties.get("name") if properties is not None else None) or "").split())
                        idx = shape.find(f"*/{{{P_NS}}}nvPr/{{{P_NS}}}ph").get("idx", "0")
                        where = " in mc:AlternateContent" if alternate else ""
                        line = f'Slide {number}, placeholder "{name[:80]}" (idx {idx[:10]}){where}: {", ".join(faults)}.'
                        if not alternate or line not in problems:  # the same shape is usually copied into each branch
                            problems.append(line)
    except (OSError, KeyError, zipfile.BadZipFile, ET.ParseError) as error:
        raise ValueError(f"Could not read the deck's slides to check their placeholders: {error}") from None
    return problems


def placeholder_geometry_report(problems):
    """The problems as one message: which placeholders, what PowerPoint does with them and the fix."""
    return ("PowerPoint will not draw these placeholders at their layout's position and size:\n  "
            + "\n  ".join(problems) + "\n" + PLACEHOLDER_GEOMETRY_ADVICE)
