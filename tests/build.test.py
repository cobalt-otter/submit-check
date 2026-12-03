"""Exercise the standalone release builder against the actual app sources."""

import base64
import hashlib
from html.parser import HTMLParser
import io
from pathlib import Path
import runpy
import unittest
import zipfile


ROOT = Path(__file__).resolve().parent.parent
BUILDER = ROOT / "scripts" / "build.py"


class Assets(HTMLParser):
    def __init__(self, page):
        super().__init__(convert_charrefs=False)
        self.inline = {"script": [], "style": []}
        self.active = None
        self.resources = []
        self.csp = ""
        self.template = ""
        self.feed(page)
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in self.inline:
            if attrs:
                self.resources.append((tag, attrs))
            self.inline[tag].append("")
            self.active = tag
        if attrs.get("src") or (tag == "link" and not attrs.get("href", "").startswith("data:")):
            self.resources.append((tag, attrs))
        if attrs.get("http-equiv", "").lower() == "content-security-policy":
            self.csp = attrs["content"]
        if attrs.get("id") == "template-download":
            self.template = attrs.get("href", "")

    def handle_endtag(self, tag):
        if self.active == tag:
            self.active = None

    def handle_data(self, data):
        if self.active:
            self.inline[self.active][-1] += data


def sources(policy, directive):
    for part in policy.split(";"):
        values = part.split()
        if values and values[0] == directive:
            return values[1:]
    return []


class BuildTests(unittest.TestCase):
    def builder(self):
        self.assertTrue(BUILDER.is_file(), "There is no standalone release builder")
        return runpy.run_path(str(BUILDER))

    def test_standalone_has_inline_assets_with_exact_content_hashes(self):
        result = self.builder()["build_release"](ROOT)
        page = result["SubmitCheck.html"].decode("utf-8")
        assets = Assets(page)
        source = Assets((ROOT / "index.html").read_text(encoding="utf-8"))
        self.assertEqual(assets.resources, [])
        self.assertEqual(len(assets.inline["style"]), 1)
        self.assertGreaterEqual(len(assets.inline["script"]), 3)
        self.assertEqual(len(assets.inline["script"]), len(source.inline["script"]))
        self.assertLess(page.index("Content-Security-Policy"), page.index("<style>"))
        self.assertLess(page.index("<body"), page.index("<script>"))
        after_style = page.split("</style>", 1)[1].split("</head>", 1)[0]
        self.assertNotRegex(after_style, r"(?m)^[ \t]+$")
        self.assertEqual(sources(assets.csp, "connect-src"), ["'none'"])
        self.assertEqual(sources(assets.csp, "default-src"), ["'none'"])
        for tag, blocks in assets.inline.items():
            expected = []
            for block in blocks:
                digest = hashlib.sha256(block.encode("utf-8")).digest()
                expected.append("'sha256-" + base64.b64encode(digest).decode("ascii") + "'")
            self.assertEqual(sources(assets.csp, tag + "-src"), expected)

    def test_standalone_has_offline_template_and_mit_notice(self):
        result = self.builder()["build_release"](ROOT)
        page = result["SubmitCheck.html"].decode("utf-8")
        template = Assets(page).template
        self.assertTrue(template.startswith("data:application/json;base64,"))
        exported_rules = base64.b64decode(template.split(",", 1)[1], validate=True)
        source_rules = (ROOT / "rules-template.json").read_text(encoding="utf-8").encode("utf-8")
        self.assertEqual(exported_rules, source_rules)
        self.assertIn((ROOT / "LICENSE").read_text(encoding="utf-8").strip(), page)

    def test_bundle_is_reproducible_and_contains_usable_demos(self):
        build = self.builder()["build_release"]
        result = build(ROOT)
        self.assertEqual(result, build(ROOT))
        with zipfile.ZipFile(io.BytesIO(result["SubmitCheck-v1.0.0.zip"])) as archive:
            self.assertEqual(archive.namelist(), [
                "SubmitCheck.html", "START-HERE.txt", "LICENSE", "sample-rules.json",
                "demo-pass.zip", "demo-missing-declaration.zip",
            ])
            self.assertIsNone(archive.testzip())
            self.assertEqual(archive.read("SubmitCheck.html"), result["SubmitCheck.html"])
            self.assertEqual(archive.read("demo-pass.zip"), (ROOT / "examples" / "normal.zip").read_bytes())
            self.assertEqual(archive.read("demo-missing-declaration.zip"),
                             (ROOT / "examples" / "missing-declaration.zip").read_bytes())
            self.assertIn(b"1.0.0", archive.read("START-HERE.txt"))
            self.assertIn("使用".encode("utf-8"), archive.read("START-HERE.txt"))
            for member in archive.infolist():
                self.assertEqual(member.compress_type, zipfile.ZIP_STORED)
                self.assertEqual(member.date_time, (2020, 1, 1, 0, 0, 0))
                self.assertEqual(member.external_attr >> 16, 0o100644)

    def test_page_rejects_remote_stylesheet_and_external_script(self):
        build_page = self.builder()["build_page"]
        source = (ROOT / "index.html").read_text(encoding="utf-8")
        for search, change in (
            ('href="style.css"', 'href="https://example.invalid/style.css"'),
            ('src="zip.js"', 'src="../zip.js"'),
        ):
            with self.subTest(search=search):
                self.assertIn(search, source)
                with self.assertRaisesRegex(ValueError, "local"):
                    build_page(ROOT, source.replace(search, change, 1))


if __name__ == "__main__":
    unittest.main()
