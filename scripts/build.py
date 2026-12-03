#!/usr/bin/env python3
"""Build or verify the standalone SubmitCheck release with Python's standard library."""

import argparse
import base64
import hashlib
from html import escape
from html.parser import HTMLParser
import io
import os
from pathlib import Path
import re
import tempfile
import zipfile


VERSION = "1.0.1"
PAGE_NAME = "SubmitCheck.html"
ZIP_NAME = f"SubmitCheck-v{VERSION}.zip"
ROOT = Path(__file__).resolve().parent.parent
START_HERE = f"""SubmitCheck v{VERSION}

English
1. Unpack the distribution and open SubmitCheck.html in a desktop browser.
2. Import sample-rules.json and select demo-pass.zip.
3. Select demo-missing-declaration.zip to see the missing declaration result.
4. Edit the example JSON in the app or in a text editor and export a copy.
5. After a check, download the text and JSON receipts if needed.

The browser reads ZIP headers and directory metadata. The report distinguishes
these metadata checks from unverified member contents, CRC and actual
decompressed size. Folder input depends on the browser and file picker.

简体中文
1. 解开发布包，用桌面浏览器打开 SubmitCheck.html。
2. 导入 sample-rules.json 并选择 demo-pass.zip，体验使用流程。
3. 选择 demo-missing-declaration.zip，查看缺少声明文件的提示。
4. 在网页或文本编辑器里修改示例规则，导出一份副本。
5. 检查后可按需下载文本和 JSON 回执。

浏览器只读取 ZIP 文件头与目录元数据。报告会标明哪些检查依据元数据，
以及哪些项目未验证，包括成员内容、CRC 和实际解压大小。
文件夹选择取决于浏览器和系统文件选择器。
"""


def read_source(path):
    return path.read_text(encoding="utf-8")


def read_asset(root, filename, extension, end_tag):
    pattern = r"[a-zA-Z0-9][a-zA-Z0-9_.-]*\." + extension
    if not isinstance(filename, str) or not re.fullmatch(pattern, filename):
        raise ValueError(f"Expected a local {extension.upper()} asset filename: {filename!r}")

    path = root / filename
    if path.resolve().parent != root.resolve():
        raise ValueError(f"Expected a local {extension.upper()} asset: {filename!r}")
    source = read_source(path)
    if f"</{end_tag}" in source.lower() or (end_tag == "script" and "<!--" in source):
        raise ValueError(f"HTML raw-text delimiter in {filename!r}")
    return "\n" + source.rstrip("\n") + "\n"


def hash_source(source):
    digest = hashlib.sha256(source.encode("utf-8")).digest()
    return "'sha256-" + base64.b64encode(digest).decode("ascii") + "'"


class InlineAssets(HTMLParser):
    """Identify the source spans to replace while preserving other HTML bytes."""

    def __init__(self, root, source):
        super().__init__(convert_charrefs=False)
        self.root = root
        self.source = source
        self.line_start = [0] + [match.end() for match in re.finditer("\n", source)]
        self.patches = []
        self.csp = None
        self.scripts = []
        self.styles = []
        self.open_script = None
        self.body_end = None
        self.template = False

    def source_offset(self):
        line, column = self.getpos()
        return self.line_start[line - 1] + column

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        start = self.source_offset()
        original = self.get_starttag_text()
        end = start + len(original)

        if any(key == "style" or key.startswith("on") for key in attrs):
            raise ValueError("Inline event handlers and style attributes are unsupported")

        if tag == "meta" and (attrs.get("http-equiv") or "").lower() == "content-security-policy":
            if self.csp is not None:
                raise ValueError("Expected one Content-Security-Policy meta tag")
            self.csp = (start, end)
        elif tag == "link":
            if attrs.get("rel") == "stylesheet":
                if attrs.keys() != {"rel", "href"}:
                    raise ValueError("Expected a plain local stylesheet link")
                block = read_asset(self.root, attrs["href"], "css", "style")
                self.styles.append(block)
                self.patches.append((start, end, "<style>" + block + "</style>"))
            elif attrs.get("rel") != "icon" or not (attrs.get("href") or "").startswith("data:"):
                raise ValueError("Expected a local stylesheet or a data URL favicon")
        elif tag == "script":
            if attrs.keys() != {"src", "defer"} or original.endswith("/>"):
                raise ValueError("Expected a local classic script tag with defer")
            self.open_script = (start, end)
            self.scripts.append(read_asset(self.root, attrs["src"], "js", "script"))
        elif tag == "style" or "src" in attrs or "srcset" in attrs:
            raise ValueError(f"Unexpected resource on <{tag}>")

        if attrs.get("id") == "template-download":
            if (tag != "a" or self.template or attrs.get("href") != "rules-template.json"
                    or attrs.get("download") != "rules-template.json"):
                raise ValueError("Expected one rules-template.json download")
            template = read_source(self.root / "rules-template.json").encode("utf-8")
            url = "data:application/json;base64," + base64.b64encode(template).decode("ascii")
            replaced, count = re.subn(r"""\bhref\s*=\s*(["'])rules-template\.json\1""",
                                      'href="' + url + '"', original)
            if count != 1:
                raise ValueError("Unable to inline the rule template link")
            self.patches.append((start, end, replaced))
            self.template = True

    def handle_endtag(self, tag):
        if tag == "script" and self.open_script is not None:
            start, end = self.open_script
            close_start = self.source_offset()
            if self.source[end:close_start].strip():
                raise ValueError("Unexpected contents in the local script tag")
            close_end = self.source.index(">", close_start) + 1
            line_start = self.source.rfind("\n", 0, start) + 1
            line_end = self.source.find("\n", close_end)
            if (line_end >= 0 and not self.source[line_start:start].strip()
                    and not self.source[close_end:line_end].strip()):
                start, close_end = line_start, line_end + 1
            self.patches.append((start, close_end, ""))
            self.open_script = None
        if tag == "body":
            self.body_end = self.source_offset()

    def render(self):
        if (self.csp is None or not self.styles or not self.scripts or not self.template
                or self.open_script is not None or self.body_end is None):
            raise ValueError("Missing CSP, stylesheet, script, rule template, or body")
        if any(change[0] < self.csp[1] and change[2].startswith("<style>")
               for change in self.patches):
            raise ValueError("The CSP must precede the stylesheet")

        policy = "; ".join([
            "default-src 'none'",
            "script-src " + " ".join(map(hash_source, self.scripts)),
            "style-src " + " ".join(map(hash_source, self.styles)),
            "img-src data:",
            "connect-src 'none'",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
        ])
        meta = '<meta http-equiv="Content-Security-Policy" content="' + escape(policy, quote=True) + '">'
        self.patches.append((*self.csp, meta))

        # Inline scripts execute immediately. At the body end, the app has its
        # DOM, just as it did with the source page's deferred classic scripts.
        scripts = "".join("  <script>" + block + "</script>\n" for block in self.scripts)
        self.patches.append((self.body_end, self.body_end, scripts))

        fragments = []
        cursor = 0
        for start, end, replacement in sorted(self.patches):
            if start < cursor:
                raise ValueError("Overlapping HTML asset tags")
            fragments.extend((self.source[cursor:start], replacement))
            cursor = end
        fragments.append(self.source[cursor:])
        return "".join(fragments)


def build_page(root, source):
    assets = InlineAssets(root, source)
    assets.feed(source)
    assets.close()
    license_text = read_source(root / "LICENSE").strip()
    if "-->" in license_text:
        raise ValueError("HTML comment delimiter in the license notice")
    return (assets.render() + "\n<!--\n" + license_text + "\n-->\n").encode("utf-8")


def build_release(root):
    page = build_page(root, read_source(root / "index.html"))
    examples = root / "examples"
    files = [
        (PAGE_NAME, page),
        ("START-HERE.txt", START_HERE.encode("utf-8")),
        ("LICENSE", read_source(root / "LICENSE").encode("utf-8")),
        ("sample-rules.json", read_source(examples / "classroom-v2.json").encode("utf-8")),
        ("demo-pass.zip", (examples / "normal.zip").read_bytes()),
        ("demo-missing-declaration.zip", (examples / "missing-declaration.zip").read_bytes()),
    ]
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", allowZip64=False) as archive:
        for name, content in files:
            member = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = 0o100644 << 16
            archive.writestr(member, content, compress_type=zipfile.ZIP_STORED)
    return {PAGE_NAME: page, ZIP_NAME: buffer.getvalue()}


def write_artifact(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as stream:
        temporary = Path(stream.name)
    try:
        temporary.write_bytes(data)
        temporary.chmod(0o644)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare both artifacts against a fresh build")
    args = parser.parse_args()
    try:
        artifacts = build_release(ROOT)
    except (OSError, ValueError) as error:
        parser.exit(1, f"SubmitCheck build failed: {error}\n")
    dist = ROOT / "dist"
    if not args.check:
        dist.mkdir(exist_ok=True)

    outdated = []
    for name, data in artifacts.items():
        path = dist / name
        if path.is_file() and path.read_bytes() == data:
            continue
        if args.check:
            outdated.append(f"dist/{name}")
        else:
            write_artifact(path, data)
    if outdated:
        parser.exit(1, f"Run python3 scripts/build.py to refresh {', '.join(outdated)}.\n")
    print(("Verified " if args.check else "Built ") + f"dist/{PAGE_NAME} and dist/{ZIP_NAME}.")


if __name__ == "__main__":
    main()
