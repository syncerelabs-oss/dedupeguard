#!/usr/bin/env python3
"""Build reproducible unminified DedupeGuard Thunderbird .xpi and run static ATN checks."""

import hashlib
import json
import os
import re
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "ext"
DIST_DIR = ROOT / "dist"

FIXED_ZIP_TIME = (2026, 12, 11, 0, 0, 0)
SKIP_NAMES = {".DS_Store", "Thumbs.db"}
SKIP_SUFFIXES = {".map", ".pyc", ".pyo", ".bak", ".tmp"}

FORBIDDEN_JS_PATTERNS = [
    (r"\.innerHTML\s*=", "assignment to innerHTML"),
    (r"\.outerHTML\s*=", "assignment to outerHTML"),
    (r"\.insertAdjacentHTML\s*\(", "insertAdjacentHTML call"),
    (r"\bdocument\.write(?:ln)?\s*\(", "document.write call"),
    (r"\beval\s*\(", "eval call"),
    (r"\bnew\s+Function\s*\(", "new Function call"),
    (r"\bsetTimeout\s*\(\s*['\"`]", "string setTimeout"),
    (r"\bsetInterval\s*\(\s*['\"`]", "string setInterval"),
    (r"http://", "plaintext http:// URL in extension JS"),
]

SECRET_PATTERNS = [
    (r"polar" + r"_oat_[A-Za-z0-9_]+", "Polar org access token"),
    (r"gh" + r"p_[A-Za-z0-9_]+", "GitHub personal token"),
    (r"re" + r"_[A-Za-z0-9_]{20,}", "Resend API key"),
    (r"BEGIN (?:RSA |EC |OPENSSH )?" + r"PRIVATE KEY", "private key block"),
]


class HtmlAuditParser(HTMLParser):
    def __init__(self, rel_path: str):
        super().__init__()
        self.rel_path = rel_path
        self.refs = []
        self.errors = []

    def handle_starttag(self, tag, attrs):
        tag_l = tag.lower()
        attr_map = dict(attrs)
        for k, v in attrs:
            kl = k.lower()
            if kl.startswith("on"):
                self.errors.append(f"{self.rel_path}: inline handler attribute '{k}' on <{tag}>")
            if kl in ("src", "href") and v:
                vl = v.strip().lower()
                if vl.startswith("javascript:"):
                    self.errors.append(f"{self.rel_path}: javascript: URL on <{tag}>")
        if tag_l == "script":
            if "src" not in attr_map:
                self.errors.append(f"{self.rel_path}: inline <script> without src attribute")
            else:
                self.refs.append(("script", attr_map["src"]))
        elif tag_l == "link" and (attr_map.get("rel") or "").lower() == "stylesheet":
            if "href" in attr_map:
                self.refs.append(("stylesheet", attr_map["href"]))
        elif tag_l == "img" and "src" in attr_map:
            self.refs.append(("img", attr_map["src"]))


def collect_ext_files() -> list[Path]:
    files = []
    for path in sorted(EXT_DIR.rglob("*")):
        if not path.is_file():
            continue
        if any(part.startswith(".") or part == "__pycache__" for part in path.relative_to(EXT_DIR).parts):
            continue
        if path.name in SKIP_NAMES or path.suffix.lower() in SKIP_SUFFIXES:
            continue
        files.append(path)
    return files


def validate_extension(files: list[Path]) -> tuple[dict, list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    manifest_path = EXT_DIR / "manifest.json"
    if not manifest_path.is_file():
        return {}, ["ext/manifest.json is missing"], warnings

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    for field in ("manifest_version", "name", "version", "description", "icons"):
        if not manifest.get(field):
            errors.append(f"manifest.json missing required field: {field}")

    gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
    if not gecko.get("id"):
        errors.append("manifest.json missing browser_specific_settings.gecko.id")
    if not gecko.get("strict_min_version"):
        errors.append("manifest.json missing browser_specific_settings.gecko.strict_min_version")

    for size, rel in (manifest.get("icons") or {}).items():
        if not (EXT_DIR / rel).is_file():
            errors.append(f"manifest.json icon '{size}' missing: ext/{rel}")

    for rel in (manifest.get("background") or {}).get("scripts", []):
        if not (EXT_DIR / rel).is_file():
            errors.append(f"manifest.json background script missing: ext/{rel}")

    for key in ("browser_action", "action"):
        ba = manifest.get(key) or {}
        di = ba.get("default_icon")
        if isinstance(di, str) and not (EXT_DIR / di).is_file():
            errors.append(f"manifest.json {key}.default_icon missing: ext/{di}")
        elif isinstance(di, dict):
            for size, rel in di.items():
                if not (EXT_DIR / rel).is_file():
                    errors.append(f"manifest.json {key}.default_icon[{size}] missing: ext/{rel}")

    rel_set = {p.relative_to(EXT_DIR).as_posix() for p in files}
    for path in files:
        rel = path.relative_to(EXT_DIR).as_posix()
        suf = path.suffix.lower()
        if suf in (".js", ".html", ".css", ".json", ".svg"):
            text = path.read_text(encoding="utf-8")
            for pat, label in SECRET_PATTERNS:
                if re.search(pat, text):
                    errors.append(f"{rel}: potential secret detected ({label})")
        if suf == ".js":
            for pat, label in FORBIDDEN_JS_PATTERNS:
                m = re.search(pat, text)
                if m:
                    line_no = text[: m.start()].count("\n") + 1
                    errors.append(f"{rel}:{line_no}: forbidden pattern ({label})")
            max_len = max((len(line) for line in text.splitlines()), default=0)
            if max_len > 1000:
                errors.append(f"{rel}: line length {max_len} looks minified (>1000 chars)")
            elif max_len > 260:
                warnings.append(f"{rel}: long line ({max_len} chars)")
        elif suf == ".html":
            if "http://" in text:
                errors.append(f"{rel}: plaintext http:// URL found")
            parser = HtmlAuditParser(rel)
            parser.feed(text)
            errors.extend(parser.errors)
            for kind, ref in parser.refs:
                if re.match(r"^(https?:)?//", ref, re.I) or ref.startswith("data:"):
                    errors.append(f"{rel}: non-local {kind} reference '{ref}'")
                    continue
                resolved = (path.parent / ref).resolve()
                try:
                    norm_rel = resolved.relative_to(EXT_DIR.resolve()).as_posix()
                except ValueError:
                    errors.append(f"{rel}: {kind} escapes ext/ directory: '{ref}'")
                    continue
                if norm_rel not in rel_set:
                    errors.append(f"{rel}: missing {kind} asset '{ref}' (resolved {norm_rel})")

    return manifest, errors, warnings


def build_xpi(files: list[Path], out_path: Path) -> str:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".xpi.tmp")
    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in files:
            arcname = path.relative_to(EXT_DIR).as_posix()
            info = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            zf.writestr(info, path.read_bytes())
    with zipfile.ZipFile(tmp_path, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(f"Corrupt ZIP member: {bad}")
    os.replace(tmp_path, out_path)
    digest = hashlib.sha256(out_path.read_bytes()).hexdigest()
    sha_path = out_path.with_name(out_path.name + ".sha256")
    sha_path.write_text(f"{digest}  {out_path.name}\n", encoding="utf-8")
    return digest


def main() -> int:
    files = collect_ext_files()
    manifest, errors, warnings = validate_extension(files)
    for w in warnings:
        print(f"WARN: {w}")
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    version = manifest["version"]
    out_path = DIST_DIR / f"dedupeguard-{version}.xpi"
    digest = build_xpi(files, out_path)
    print(f"OK: built {out_path.relative_to(ROOT)} ({out_path.stat().st_size} bytes, {len(files)} files)")
    print(f"SHA256: {digest}")
    for p in files:
        rel = p.relative_to(EXT_DIR).as_posix()
        print(f"  - {rel} ({p.stat().st_size}B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
