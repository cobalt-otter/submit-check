#!/usr/bin/env python3
"""Build the original, synthetic samples using the Python standard library."""

import argparse
import io
import json
from pathlib import Path
import zipfile


def page_pdf(message):
    content = b"BT /F1 18 Tf 40 160 Td (" + message + b") Tj ET\n"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 220] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"endstream",
    ]
    data = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref_offset = len(data)
    data += b"xref\n0 %d\n0000000000 65535 f \n" % len(offsets)
    for offset in offsets[1:]:
        data += b"%010d 00000 n \n" % offset
    data += (
        b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n"
        % (len(offsets), xref_offset)
    )
    return bytes(data)


def make_zip(entries):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", allowZip64=False) as archive:
        for name, data, compression in entries:
            entry = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=compression, compresslevel=9)
    return output.getvalue()


def fixtures():
    report = page_pdf(b"Synthetic example report")
    declaration = page_pdf(b"Synthetic example declaration")
    stored = zipfile.ZIP_STORED
    required = [("report.pdf", report, stored), ("declaration.pdf", declaration, stored)]
    normal = make_zip(required + [("notes.txt", b"Original synthetic sample.\n", stored)])
    limit_rules = {
        "version": 1,
        "requiredFiles": ["report.pdf", "declaration.pdf"],
        "allowedExtensions": [".pdf", ".txt"],
        "maxFileBytes": 10_485_760,
        "maxZipBytes": 256,
        "topLevel": "root",
    }
    return {
        "normal.zip": normal,
        "missing-declaration.zip": make_zip(required[:1]),
        "wrapped.zip": make_zip([("submission/" + name, data, method) for name, data, method in required]),
        "multiple-folders.zip": make_zip(
            [("group-a/report.pdf", report, stored), ("group-b/declaration.pdf", declaration, stored)]
        ),
        "over-limit.zip": make_zip(
            required + [("oversized.txt", b"0" * 10_485_761, zipfile.ZIP_DEFLATED)]
        ),
        "malformed.zip": normal[:-1],
        "tight-zip-limit.json": (json.dumps(limit_rules, indent=2) + "\n").encode("utf-8"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify committed sample bytes")
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent
    for name, expected in fixtures().items():
        path = directory / name
        if args.check:
            if not path.is_file() or path.read_bytes() != expected:
                parser.exit(1, "Sample differs: " + name + "\n")
        else:
            path.write_bytes(expected)
    print("Verified synthetic samples." if args.check else "Generated synthetic samples.")


if __name__ == "__main__":
    main()
