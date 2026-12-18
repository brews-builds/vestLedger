#!/usr/bin/env python3
"""Sync VestLedger engine, UI, externalized app.js, headers, and icons into public/.

Creates / updates:
  - public/python/vestledger_bundle.zip  (pure-Python vestledger/ package, excluding desktop.py)
  - public/js/app.js                     (extracted from ui/index.html so CSP drops 'unsafe-inline')
  - public/index.html                    (patched with strict CSP, cache-busted URLs & sessionStorage)
  - public/_headers                      (generated from the same single-source-of-truth CSP)
  - public/assets/{logo,favicon-32,apple-touch-icon}.png

Does NOT modify anything in ../vestledger_desktop.
"""

import hashlib
import re
import shutil
import subprocess
import sys
import urllib.parse
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_REPO = ROOT.parent / "vestledger_desktop"
SRC_PKG = SRC_REPO / "vestledger"
SRC_UI = SRC_REPO / "ui" / "index.html"
SRC_LOGO = SRC_REPO / "assets" / "logo.png"

OUT_ZIP = ROOT / "public" / "python" / "vestledger_bundle.zip"
OUT_HTML = ROOT / "public" / "index.html"
OUT_APP_JS = ROOT / "public" / "js" / "app.js"
OUT_HEADERS = ROOT / "public" / "_headers"
OUT_ASSETS = ROOT / "public" / "assets"
BRIDGE_JS = ROOT / "public" / "js" / "pyodide-bridge.js"
WORKER_JS = ROOT / "public" / "js" / "py-worker.js"

EXCLUDED_FILES = {"desktop.py"}

# Single source of truth for Content-Security-Policy (used in both _headers and index.html).
# Zero third-party scripts, zero 'unsafe-inline' scripts, zero 'unsafe-eval', zero PyPI.
CSP_HEADER_ONLY = (
    "default-src 'none'; "
    "script-src 'self' 'wasm-unsafe-eval'; "
    "worker-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "font-src 'self' data:; "
    "connect-src 'self' https://raw.githubusercontent.com; "
    "frame-src 'none'; "
    "frame-ancestors 'none'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'none'; "
    "upgrade-insecure-requests"
)

# Meta CSP omits frame-ancestors (browsers ignore frame-ancestors in <meta> and log a console warning).
CSP_META = CSP_HEADER_ONLY.replace("frame-ancestors 'none'; ", "")


def _short_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:10]


def build_bundle() -> list[str]:
    if not SRC_PKG.is_dir():
        raise FileNotFoundError(f"Source package not found: {SRC_PKG}")
    OUT_ZIP.parent.mkdir(parents=True, exist_ok=True)
    added: list[str] = []

    py_files = sorted(SRC_PKG.rglob("*.py"))
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in py_files:
            if "__pycache__" in path.parts:
                continue
            rel = path.relative_to(SRC_REPO)
            if path.name in EXCLUDED_FILES:
                continue
            info = zipfile.ZipInfo(str(rel).replace("\\", "/"))
            info.date_time = (2025, 1, 1, 0, 0, 0)
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, path.read_bytes())
            added.append(info.filename)

    return added


def build_index_and_app_js() -> None:
    if not SRC_UI.is_file():
        raise FileNotFoundError(f"Source UI not found: {SRC_UI}")
    html = SRC_UI.read_text(encoding="utf-8")

    # Remove stale desktop-only HTML comment
    html = re.sub(r"<!--\s*Local-only page:.*?-->\s*", "", html, count=1)

    # Update CSP meta tag
    html, count = re.subn(
        r'<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*/?>',
        f'<meta http-equiv="Content-Security-Policy" content="{CSP_META}">',
        html,
        count=1,
        flags=re.IGNORECASE,
    )
    if count == 0:
        html = html.replace(
            "<head>",
            f'<head>\n<meta http-equiv="Content-Security-Policy" content="{CSP_META}">',
            1,
        )

    # Fix asset paths for web root
    html = html.replace("../assets/", "/assets/")

    # Replace oversized logo favicon with lightweight 32x32 + apple-touch-icon
    icon_tags = (
        '<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png" />\n'
        '<link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png" />'
    )
    html, icon_cnt = re.subn(
        r'<link\s+rel="icon"[^>]*/>',
        icon_tags,
        html,
        count=1,
        flags=re.IGNORECASE,
    )
    if icon_cnt == 0:
        html = html.replace("</title>", "</title>\n" + icon_tags, 1)

    # Privacy hardening: use sessionStorage instead of localStorage
    html = html.replace("localStorage.", "sessionStorage.")

    # Extract inline <script>...</script> to public/js/app.js so CSP drops 'unsafe-inline'
    script_match = re.search(r"<script>([\s\S]*?)</script>", html)
    if not script_match:
        raise ValueError("Could not find inline <script> block in source ui/index.html")
    app_js_code = script_match.group(1).lstrip("\n")
    OUT_APP_JS.parent.mkdir(parents=True, exist_ok=True)
    OUT_APP_JS.write_text(app_js_code, encoding="utf-8")

    # Compute cache-busting hashes for all JS & bundle files
    bridge_v = _short_hash(BRIDGE_JS)
    app_v = _short_hash(OUT_APP_JS)
    worker_v = _short_hash(WORKER_JS)
    bundle_v = _short_hash(OUT_ZIP)

    bundle_url = f"/python/vestledger_bundle.zip?v={bundle_v}"
    worker_url = f"/js/py-worker.js?v={worker_v}&bundle={urllib.parse.quote(bundle_url, safe='')}"

    external_scripts = (
        f'<script src="/js/pyodide-bridge.js?v={bridge_v}"></script>\n'
        f'<script src="/js/app.js?v={app_v}"></script>'
    )
    # Slice with script_match's offsets BEFORE anything else changes the string's length
    # (inserting the meta tag first shifted the offsets and cut off the end of the page).
    html = html[: script_match.start()] + external_scripts + html[script_match.end() :]

    meta_assets = f'<meta name="vl-assets" data-worker="{worker_url}" />'
    html = html.replace("</head>", f"{meta_assets}\n</head>", 1)

    OUT_HTML.parent.mkdir(parents=True, exist_ok=True)
    OUT_HTML.write_text(html, encoding="utf-8")


def build_headers() -> None:
    content = (
        "/*\n"
        "  Strict-Transport-Security: max-age=31536000; includeSubDomains\n"
        "  X-Frame-Options: DENY\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Referrer-Policy: no-referrer\n"
        "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), clipboard-read=(), display-capture=()\n"
        "  Cross-Origin-Opener-Policy: same-origin\n"
        "  Cross-Origin-Resource-Policy: same-origin\n"
        f"  Content-Security-Policy: {CSP_HEADER_ONLY}\n"
        "\n"
        "/\n"
        "  Cache-Control: no-cache\n"
        "\n"
        "/index.html\n"
        "  Cache-Control: no-cache\n"
        "\n"
        "/js/*\n"
        "  Cache-Control: public, max-age=31536000, immutable\n"
        "\n"
        "/python/*\n"
        "  Cache-Control: public, max-age=31536000, immutable\n"
        "\n"
        "/pyodide/*\n"
        "  Cache-Control: public, max-age=31536000, immutable\n"
        "\n"
        "/assets/*\n"
        "  Cache-Control: public, max-age=86400\n"
        "\n"
        "/favicon.ico\n"
        "  Cache-Control: public, max-age=86400\n"
    )
    OUT_HEADERS.write_text(content, encoding="utf-8")


def _resize_png(src: Path, dst: Path, size: int) -> bool:
    if sys.platform == "darwin" and shutil.which("sips"):
        res = subprocess.run(
            ["sips", "-z", str(size), str(size), str(src), "--out", str(dst)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.returncode == 0 and dst.is_file()
    return False


def sync_assets() -> None:
    if not SRC_LOGO.is_file():
        return
    OUT_ASSETS.mkdir(parents=True, exist_ok=True)
    targets = [
        (OUT_ASSETS / "favicon-32.png", 32),
        (OUT_ASSETS / "apple-touch-icon.png", 180),
        (OUT_ASSETS / "logo.png", 128),
    ]
    for dst, size in targets:
        if not _resize_png(SRC_LOGO, dst, size):
            shutil.copy2(SRC_LOGO, dst)


def main() -> None:
    files = build_bundle()
    build_index_and_app_js()
    build_headers()
    sync_assets()
    size_kb = OUT_ZIP.stat().st_size / 1024.0
    print(f"Built {OUT_ZIP.relative_to(ROOT)} ({len(files)} Python files, {size_kb:.1f} KB)")
    print(f"Built {OUT_APP_JS.relative_to(ROOT)} ({OUT_APP_JS.stat().st_size / 1024.0:.1f} KB)")
    print(f"Built {OUT_HTML.relative_to(ROOT)} & {OUT_HEADERS.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
