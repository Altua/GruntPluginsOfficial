"""Tests for slides_agenda.py. Run from the repository root:
    python -m unittest discover -s plugins/grunt/skills/grunt-slides/scripts -p "test_*.py"
"""

import base64
import io
import json
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import slides_agenda  # noqa: E402

PLACEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e"
TOKEN = PLACEMENT.replace("-", "") + "." + base64.b32encode(bytes(range(32))).decode().rstrip("=")
URL = f"https://assets.grunt.io/agenda/{PLACEMENT}?token={TOKEN}"
SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="80 140 800 340" width="800" height="340">
<style>
.f1{font-size:44px;font-family:Aptos, sans-serif;fill:#000000;}
</style>
<rect x="80" y="226" width="800" height="82" style="fill:#ffbe70;stroke-width:0"/>
<g><text transform="translate(116,271) scale(0.25)"><tspan class="f1">Market</tspan></text></g>
</svg>"""
PAYLOAD = base64.b64encode(b"serialized").decode()


def agenda_object(slide, kind="chapter", marker="[grunt-agenda:v1.eyJrIjoiYyIsImwiOjEsInQiOiJNYXJrZXQifQ]", **changes):
    item = {"slideNumber": slide, "kind": kind, "number": "1" if kind == "chapter" else None,
            "pageObjectKey": f"00000000-0000-4000-8000-{slide:012d}", "objectType": "Agenda (Chapter)", "svg": SVG,
            "svgBounds": {"x": 80, "y": 140, "width": 800, "height": 340}, "pageObjectBase64": PAYLOAD,
            "resourcesBase64": PAYLOAD, "shapeBoundsBase64": PAYLOAD, "altMarker": marker}
    item.update(changes)
    return item


def placement(*objects):
    return {"schemaVersion": 1, "kind": "agenda", "placementId": PLACEMENT,
            "deck": {"slideCount": 6, "slideWidth": 960, "slideHeight": 540},
            "objects": list(objects) or [agenda_object(4), agenda_object(2, "tableOfContents", "[grunt-agenda:v1.eyJrIjoidCJ9]")]}


class SlidesPicturesTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name) / "agenda"

    def test_one_picture_per_agenda_slide_in_slide_order_with_its_marker_and_canvas_box(self):
        pictures, warnings = slides_agenda.slides_pictures(placement(), self.folder)
        self.assertEqual(warnings, [])
        self.assertEqual([(p["slide_number"], p["kind"], p["alt_marker"]) for p in pictures],
                         [(2, "tableOfContents", "[grunt-agenda:v1.eyJrIjoidCJ9]"),
                          (4, "chapter", "[grunt-agenda:v1.eyJrIjoiYyIsImwiOjEsInQiOiJNYXJrZXQifQ]")])
        # Points to canvas pixels: the canvas is 1920 across a 960-point slide.
        self.assertEqual({key: pictures[1][key] for key in ("slide_left", "slide_top", "slide_width", "slide_height")},
                         {"slide_left": 160, "slide_top": 280, "slide_width": 1600, "slide_height": 680})
        self.assertEqual(Path(pictures[1]["svg_path"]).name, "agenda-slide-4.svg")

    def test_the_pictures_keep_their_text_styles_without_a_style_block(self):
        pictures, _ = slides_agenda.slides_pictures(placement(), self.folder)
        root = ET.fromstring(Path(pictures[0]["svg_path"]).read_bytes())
        self.assertEqual(root.findall(".//{http://www.w3.org/2000/svg}style"), [])
        label = root.find(".//{http://www.w3.org/2000/svg}tspan")
        self.assertIn("font-size:44px", label.get("style"))
        self.assertIsNone(label.get("class"))

    def test_a_placement_without_markers_writes_nothing(self):
        for marker in (None, "", "[grunt:17be130b-3032-4002-a696-fe1a5410796b@" + "a" * 64 + "]",
                       "[grunt-agenda:v2.eyJrIjoidCJ9]", "[grunt-agenda:v1.not base64url]", "x[grunt-agenda:v1.eyJrIjoidCJ9] "):
            with self.subTest(marker), self.assertRaises(ValueError):
                slides_agenda.slides_pictures(placement(agenda_object(4), agenda_object(5, marker=marker)), self.folder)
            self.assertFalse(self.folder.exists())


class CommandLineTests(unittest.TestCase):
    def test_the_link_is_read_from_a_file_and_only_pictures_and_markers_come_out(self):
        _, agenda_placement = slides_agenda.load_agenda_helper()
        import download_chart

        class Opener:
            def open(self, request, timeout):
                response = io.BytesIO(json.dumps(placement()).encode())
                response.headers = {"Content-Type": "application/json"}
                return response

        printed = io.StringIO()
        with tempfile.TemporaryDirectory() as folder, patch.object(download_chart, "build_opener", return_value=Opener()):
            link = Path(folder) / "agenda.url"
            link.write_text(URL, encoding="utf-8")
            arguments = ["slides_agenda.py", "--url-file", str(link), "--output-dir", str(Path(folder) / "out")]
            with patch("sys.argv", arguments), redirect_stdout(printed), redirect_stderr(printed):
                slides_agenda.main()
            self.assertFalse(link.exists())
            written = sorted(path.name for path in (Path(folder) / "out").iterdir())
        self.assertEqual(written, ["agenda-slide-2.svg", "agenda-slide-4.svg"])
        result = json.loads(printed.getvalue())
        self.assertEqual(len(result["pictures"]), 2)
        self.assertEqual(result["font_families"], ["Aptos, sans-serif"])
        self.assertNotIn(TOKEN, printed.getvalue())
        self.assertNotIn(PAYLOAD, printed.getvalue())
        self.assertIsNotNone(agenda_placement.parse_placement_url(URL, ("https://assets.grunt.io",)))


if __name__ == "__main__":
    unittest.main()
