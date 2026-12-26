"""A Grunt agenda built into a .pptx: the deck outline, the placement download and its insertion."""
import base64
import copy
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import agenda_placement as ap
import download_chart as dc
import insert_chart as ic
import pptx_validation as pv
from pptx import Presentation
from pptx.util import Emu

ORIGIN = "https://assets.grunt.io"
PLACEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e"
TOKEN = PLACEMENT.replace("-", "") + "." + base64.b32encode(bytes(range(32))).decode().rstrip("=")
URL = f"{ORIGIN}/agenda/{PLACEMENT}?token={TOKEN}"
SVG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="80 140 800 340" width="800" height="340">'
       '<style>.a{font-family:Aptos, sans-serif}</style><rect x="80" y="140" width="800" height="340"/></svg>')
# What the add-in's serializer writes first for an agenda object: its type's name.
CHAPTER = base64.b64encode(b"\x01\x05\x02\xf6\x03\x0a@Altua.Oak.Core.DocumentModel.AgendaChapterObject, Altua.Oak.Core" + b"\0" * 40).decode()
CONTENTS = base64.b64encode(b"\x01\x05\x02\xa7\x02\x0aGAltua.Oak.Core.DocumentModel.AgendaTableOfContentObject, Altua.Oak.Core").decode()
CHART = base64.b64encode(b"\x01\x05\x02\xa7\x02\x0a:Altua.Oak.Core.DocumentModel.ChartObject, Altua.Oak.Core").decode()
RESOURCES = base64.b64encode(b"serialized agenda master").decode()
SHAPE_BOUNDS = base64.b64encode(b"serialized rectangle").decode()
KEYS = ["69bf9c61-512c-45ff-bc2f-8fecbcd11bd3", "085b7ffa-9ebe-41bb-a5a4-55a64c0f552c", "8f00232c-2029-47f1-a34a-d41a7013e99c"]


def deck(path, titles=("Review", "Agenda", "Introduction", "Market", "Thank you"), hidden=()):
    """A 16:9 deck with one title-only slide per title."""
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(12192000), Emu(6858000)
    for number, title in enumerate(titles, 1):
        slide = prs.slides.add_slide(prs.slide_layouts[5])
        slide.shapes.title.text = title
        if number in hidden:
            slide._element.set("show", "0")
    prs.save(path)
    return prs


def agenda_object(slide, kind="chapter", key=KEYS[1], number="1", **changes):
    item = {"slideNumber": slide, "kind": kind, "number": number, "pageObjectKey": key,
            "objectType": "Agenda (Chapter)" if kind == "chapter" else "Agenda (Table of Content)", "svg": SVG,
            "svgBounds": {"x": 80, "y": 140, "width": 800, "height": 340},
            "pageObjectBase64": CHAPTER if kind == "chapter" else CONTENTS, "resourcesBase64": RESOURCES,
            "shapeBoundsBase64": SHAPE_BOUNDS, "altMarker": "[grunt-agenda:v1.eyJrIjoidCJ9]"}
    item.update(changes)
    return item


def placement(fingerprint=None, objects=None, slide_count=5, **changes):
    body = {"schemaVersion": 1, "kind": "agenda", "placementId": PLACEMENT, "expiresAt": "2031-01-01T00:15:00Z",
            "deck": {"slideCount": slide_count, "slideWidth": 960.0, "slideHeight": 540.0},
            "objects": objects or [agenda_object(2, "tableOfContents", KEYS[0], None), agenda_object(3),
                                   agenda_object(4, key=KEYS[2], number="2")]}
    if fingerprint:
        body["deck"]["fingerprint"] = fingerprint
    body.update(changes)
    return body


def shape_tags(slide):
    """Each tagged shape of a slide as (shape name, {tag name: value})."""
    found = []
    for shape in slide._element.iter(f"{{{ap.P_NS}}}sp"):
        tags = ap._shape_tags(slide, shape)
        if tags:
            found.append((shape.find(f".//{{{ap.P_NS}}}cNvPr").get("name"), tags))
    return found


class ValidationTests(unittest.TestCase):
    def test_a_whole_agenda_is_accepted_and_its_objects_returned(self):
        self.assertEqual([item["slideNumber"] for item in pv.validate_agenda_placement(placement("a" * 64))], [2, 3, 4])

    def test_what_is_not_an_agenda_placement_is_refused_without_quoting_it(self):
        cases = {
            "another schema": placement(schemaVersion=2),
            "a chart placement": placement(kind="chart"),
            "no deck": placement(deck=None),
            "no slide count": placement(deck={"slideWidth": 960, "slideHeight": 540}),
            "a fingerprint that is not one": placement("A" * 64),
            "no objects": {**placement(), "objects": []},
            "a slide outside the deck": placement(objects=[agenda_object(6)]),
            "two objects on one slide": placement(objects=[agenda_object(3), agenda_object(3, key=KEYS[2])]),
            "a repeated key": placement(objects=[agenda_object(3), agenda_object(4)]),
            "an unknown kind": placement(objects=[agenda_object(3, kind="chapter") | {"kind": "section"}]),
            "no agenda master": placement(objects=[agenda_object(3, resourcesBase64=None)]),
            "a payload that is not base64": placement(objects=[agenda_object(3, pageObjectBase64="Secret title!")]),
            "a drawing with HTML in it": placement(objects=[agenda_object(3, svg=SVG.replace("<rect", "<foreignObject/><rect"))]),
            "a number that is not text": placement(objects=[agenda_object(3, number=1)]),
        }
        for name, body in cases.items():
            with self.subTest(name), self.assertRaises(ValueError) as refused:
                pv.validate_agenda_placement(body)
            self.assertNotIn("Secret title", str(refused.exception))


class LinkTests(unittest.TestCase):
    def test_the_link_the_tool_returns_names_its_placement(self):
        self.assertEqual(ap.parse_placement_url(URL, (ORIGIN,)), PLACEMENT)
        customer = f"https://grunt.example.com/api/agenda/{PLACEMENT}?token={TOKEN}"
        self.assertEqual(ap.parse_placement_url(customer, (ORIGIN, "https://grunt.example.com")), PLACEMENT)

    def test_anything_else_is_not_a_placement_link(self):
        other = "1" * 32 + TOKEN[32:]
        for name, url in {
            "another origin": URL.replace(ORIGIN, "https://assets.example.com"),
            "plain http": URL.replace("https://", "http://"),
            "an asset link": f"{ORIGIN}/{PLACEMENT}?token={TOKEN}",
            "a token for another placement": URL.replace(TOKEN, other),
            "a malformed token": URL[:-3],
            "a second query field": URL + "&x=1",
            "a repeated token": URL + f"&token={TOKEN}",
            "credentials": URL.replace("https://", "https://user:secret@"),
            "a fragment": URL + "#top",
            "a port the allow list does not name": URL.replace(ORIGIN, ORIGIN + ":8443"),
            "white space": URL + " ",
            "not text": None,
        }.items():
            with self.subTest(name):
                self.assertIsNone(ap.parse_placement_url(url, (ORIGIN,)))


class DownloadTests(unittest.TestCase):
    def download(self, body, url=URL, content_type="application/json"):
        calls = []

        class Opener:
            def open(self, request, timeout):
                calls.append(request.full_url)
                content = body if isinstance(body, bytes) else json.dumps(body).encode()
                response = io.BytesIO(content)
                response.headers = {"Content-Type": content_type}
                return response

        printed = io.StringIO()
        with tempfile.TemporaryDirectory() as folder, patch.object(dc, "build_opener", return_value=Opener()):
            output = Path(folder) / "agenda.json"
            try:
                with redirect_stdout(printed), redirect_stderr(printed):
                    document = ap.download(url, str(output), dc.DEFAULT_ASSET_LINK_ORIGINS)
            except SystemExit:
                self.assertFalse(output.exists())
                document = None
            saved = output.read_text(encoding="utf-8") if output.exists() else None
        self.assertNotIn(TOKEN, printed.getvalue())
        return document, saved, calls, printed.getvalue()

    def test_the_placement_is_saved_without_its_link(self):
        document, saved, calls, _ = self.download(placement("a" * 64))
        self.assertEqual(calls, [URL])
        self.assertEqual(json.loads(saved), document)
        self.assertNotIn(TOKEN, saved)
        self.assertNotIn("token=", saved)

    def test_the_summary_names_slides_and_fonts_but_no_payload(self):
        document, _, _, _ = self.download(placement())
        summary = json.dumps(ap.placement_summary("agenda.json", document))
        self.assertIn('"slide_number": 3', summary)
        self.assertIn("Aptos", summary)
        self.assertNotIn(CHAPTER, summary)
        self.assertNotIn("<svg", summary)

    def test_a_link_elsewhere_is_refused_before_any_request(self):
        document, _, calls, printed = self.download(placement(), url=URL.replace(ORIGIN, "https://assets.example.com"))
        self.assertIsNone(document)
        self.assertEqual(calls, [])
        self.assertIn("--trust-origin", printed)

    def test_a_response_that_is_not_this_placement_is_refused(self):
        other = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
        for name, body in {"another placement": placement(placementId=other), "not an agenda": {"schemaVersion": 1},
                           "not JSON": b"<html>", "not UTF-8": b"\xff\xfe"}.items():
            with self.subTest(name):
                self.assertIsNone(self.download(body)[0])
        self.assertIsNone(self.download(placement(), content_type="text/html")[0])

    def test_the_command_line_reads_the_link_from_a_file_and_deletes_it(self):
        class Opener:
            def open(self, request, timeout):
                response = io.BytesIO(json.dumps(placement()).encode())
                response.headers = {"Content-Type": "application/json"}
                return response

        printed = io.StringIO()
        with tempfile.TemporaryDirectory() as folder, patch.object(dc, "build_opener", return_value=Opener()):
            link, output = Path(folder) / "agenda.url", Path(folder) / "agenda.json"
            link.write_text(URL + "\n", encoding="utf-8")
            arguments = ["agenda_placement.py", "download", "--url-file", str(link), "--output", str(output)]
            with patch("sys.argv", arguments), redirect_stdout(printed), redirect_stderr(printed):
                ap.main()
            self.assertFalse(link.exists())
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["placementId"], PLACEMENT)
        self.assertEqual(json.loads(printed.getvalue())["object_count"], 3)
        self.assertNotIn(TOKEN, printed.getvalue())


class DeckTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = str(Path(self.folder.name) / "deck.pptx")

    def state(self, **options):
        deck(self.path, **options)
        return ap.deck_state(Presentation(self.path))

    def test_the_outline_is_the_tools_deck_arguments(self):
        deck(self.path, hidden=(4,))
        arguments = ap.outline(self.path)
        self.assertEqual({key: arguments[key] for key in ("slideWidth", "slideHeight", "slideCount", "hiddenSlides")},
                         {"slideWidth": 960.0, "slideHeight": 540.0, "slideCount": 5, "hiddenSlides": [4]})
        self.assertRegex(arguments["deckFingerprint"], r"\A[0-9a-f]{64}\Z")
        self.assertEqual(sorted(arguments["theme"]["colors"]), sorted(name for name, _ in ap.THEME_COLOURS))
        self.assertTrue(all(pv.re.fullmatch(r"#[0-9A-F]{6}", colour) for colour in arguments["theme"]["colors"].values()))
        self.assertEqual(arguments["theme"]["font"], "Calibri")

    def test_the_fingerprint_follows_the_slides_and_nothing_else(self):
        first = self.state()["fingerprint"]
        self.assertEqual(self.state(titles=("Other", "Words", "On", "Every", "Slide"))["fingerprint"], first)
        self.assertNotEqual(self.state(hidden=(2,))["fingerprint"], first)
        self.assertNotEqual(self.state(titles=("One", "Two", "Three", "Four"))["fingerprint"], first)

        prs = deck(self.path)
        slides = prs.slides._sldIdLst
        slides.insert(0, slides[-1])
        self.assertNotEqual(ap.deck_state(prs)["fingerprint"], first)

    def test_a_dark_master_maps_text_and_background_the_other_way(self):
        prs = deck(self.path)
        colour_map = prs.slide_masters[0]._element.find(f"{{{ap.P_NS}}}clrMap")
        colour_map.set("bg1", "dk1")
        colour_map.set("tx1", "lt1")
        colours = ap.deck_theme(prs)["colors"]
        self.assertEqual((colours["background1"], colours["text1"]), ("#000000", "#FFFFFF"))

    def test_an_agenda_already_in_the_deck_is_found_by_its_payload(self):
        self.assertTrue(ap.is_agenda_payload(CHAPTER))
        self.assertTrue(ap.is_agenda_payload(CONTENTS))
        self.assertTrue(ap.is_agenda_payload("-2-" + CHAPTER))
        for other in (CHART, "", "not base64 at all!", None):
            self.assertFalse(ap.is_agenda_payload(other))

        prs = deck(self.path)
        slide = prs.slides[2]
        ic.add_grunt_web_chart_shape(slide, slide.part, SVG.encode(), b"png", 0, 0, 100, 100, "Grunt object",
                                     {"GRUNT-PAGEOBJECT": KEYS[0], "GRUNT-X-PAGEOBJECT": CHAPTER})
        prs.save(self.path)
        self.assertEqual(ap.deck_state(Presentation(self.path))["agenda_slides"], [3])
        with self.assertRaises(ValueError) as refused:
            ap.outline(self.path)
        self.assertIn("already has Grunt agenda objects (slide 3)", str(refused.exception))


class InsertTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.base = Path(self.folder.name)
        self.deck = str(self.base / "deck.pptx")
        self.output = str(self.base / "out.pptx")
        deck(self.deck)
        self.fingerprint = ap.outline(self.deck)["deckFingerprint"]
        patcher = patch.object(ic, "svg_to_png", return_value=b"png")
        patcher.start()
        self.addCleanup(patcher.stop)

    def insert(self, body, manifest=None, source=None):
        (self.base / "agenda.json").write_text(json.dumps(body), encoding="utf-8")
        return ic.insert_charts(source or self.deck, self.output, manifest or [{"agenda": "agenda.json"}], base_dir=self.base)

    def refused(self, body, says, **options):
        Path(self.output).unlink(missing_ok=True)
        with self.assertRaises(ValueError) as refusal:
            self.insert(body, **options)
        self.assertIn(says, str(refusal.exception))
        self.assertFalse(Path(self.output).exists())

    def test_every_agenda_object_lands_on_its_slide_as_a_native_shape_with_no_asset_tags(self):
        result = self.insert(placement(self.fingerprint))
        self.assertEqual([(item["slide"], item["kind"], item["number"]) for item in result["placements"]],
                         [(1, "tableOfContents", None), (2, "chapter", "1"), (3, "chapter", "2")])

        slides = list(Presentation(self.output).slides)
        self.assertEqual([len(shape_tags(slide)) for slide in slides], [0, 1, 1, 1, 0])
        for slide, key, payload in zip(slides[1:4], KEYS, (CONTENTS, CHAPTER, CHAPTER)):
            name, tags = shape_tags(slide)[0]
            self.assertEqual(name, f"Grunt object {key}")
            self.assertEqual(tags, {"GRUNT-PAGEOBJECT": key, "GRUNT-X-PAGEOBJECT": payload,
                                    "GRUNT-X-RESOURCES": RESOURCES, "GRUNT-X-SHAPEBOUNDS": SHAPE_BOUNDS})
            offset = slide._element.find(f".//{{{ic.A_NS}}}xfrm/{{{ic.A_NS}}}off")
            extent = slide._element.findall(f".//{{{ic.A_NS}}}xfrm/{{{ic.A_NS}}}ext")[-1]
            self.assertEqual((offset.get("x"), offset.get("y"), extent.get("cx"), extent.get("cy")),
                             ("1016000", "1778000", "10160000", "4318000"))

    def test_an_agenda_drawn_for_other_slides_is_refused(self):
        self.refused(placement("b" * 64), "added, removed, reordered, hidden or shown")
        self.refused(placement(self.fingerprint, slide_count=6, objects=[agenda_object(6)]), "this deck has 5")
        wide = placement(self.fingerprint)
        wide["deck"]["slideWidth"] = 720.0
        self.refused(wide, "720 x 540 pt")

    def test_without_a_fingerprint_the_slide_count_and_size_still_have_to_match(self):
        self.assertEqual(self.insert(placement())["inserted"], 3)
        self.refused(placement(slide_count=4, objects=[agenda_object(3)]), "this deck has 5")

    def test_a_deck_takes_one_agenda(self):
        self.refused(placement(self.fingerprint), "a manifest takes one agenda placement",
                     manifest=[{"agenda": "agenda.json"}, {"agenda": "agenda.json"}])
        self.refused(placement(self.fingerprint), "takes only agenda", manifest=[{"agenda": "agenda.json", "slide": 2}])

        self.insert(placement(self.fingerprint))
        second = copy.deepcopy(placement(self.fingerprint))
        Path(self.output).replace(self.base / "with-agenda.pptx")
        self.refused(second, "already has Grunt agenda objects (slide 2, 3, 4)", source=str(self.base / "with-agenda.pptx"))

    def test_an_agenda_reaching_past_the_slide_is_refused(self):
        beyond = agenda_object(3, svgBounds={"x": 80, "y": 140, "width": 900, "height": 340})
        self.refused(placement(self.fingerprint, objects=[beyond]), "extends beyond the slide")

    def test_a_file_that_is_not_a_placement_is_refused(self):
        self.refused({"schemaVersion": 1}, "Download it again with agenda_placement.py download")


if __name__ == "__main__":
    unittest.main()
