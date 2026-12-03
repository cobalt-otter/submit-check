#!/usr/bin/env python3
"""Check tracked and prospective release files for accidental local/private material."""
import io
import re
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SIGNATURES = {
    "GitHub credential": rb"(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}",
    "private key": rb"-----BEGIN [A-Z ]*PRIVATE KEY-----",
    "cloud access key": rb"(?:AKIA|ASIA)[0-9A-Z]{16}",
    "OpenAI credential": rb"sk-(?:proj-)?[A-Za-z0-9_-]{24,}",
    "user home path": rb"(?:/" + rb"Users/|/" + rb"home/|[a-zA-Z]:\\Users\\)[A-Za-z0-9_.-]+[/\\]",
}
DENIED_NAMES = {".env", ".DS_Store", "id_rsa", "id_ed25519", ".npmrc", ".pypirc"}
COMPILED = [(label, re.compile(pattern)) for label, pattern in SIGNATURES.items()]
LIMIT = 32 * 1024 * 1024


def check_bytes(label, data):
    findings = [kind for kind, pattern in COMPILED if pattern.search(data)]
    if findings:
        raise SystemExit(label + " matched: " + ", ".join(findings))


def inspect_archive(label, data):
    # Inspect only project-owned release/demo fixtures, never user submissions.
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > 2000 or sum(item.file_size for item in infos) > LIMIT:
            raise SystemExit("Unexpected distribution or fixture size: " + label)
        for item in infos:
            parts = item.filename.replace("\\", "/").split("/")
            if item.filename.startswith("/") or ".." in parts or ".git" in parts:
                raise SystemExit("Unexpected archive path in " + label)
            check_bytes(label + "/" + item.filename, archive.read(item))


def main():
    names = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT
    ).decode().strip("\0").split("\0")
    for name in names:
        path = ROOT / name
        if path.name in DENIED_NAMES or path.name.endswith((".pem", ".key")):
            raise SystemExit("Unexpected private/configuration file: " + name)
        if path.is_symlink() or not path.is_file() or path.stat().st_size > LIMIT:
            raise SystemExit("Unexpected size or file type: " + name)
        data = path.read_bytes()
        check_bytes(name, data)
        if path.suffix == ".zip":
            if name == "examples/malformed.zip":
                if data != (ROOT / "examples/normal.zip").read_bytes()[:-1]:
                    raise SystemExit("Malformed fixture no longer matches the synthetic generator.")
            else:
                inspect_archive(name, data)
    print("Release scan passed for", len(names), "files.")


if __name__ == "__main__":
    main()
