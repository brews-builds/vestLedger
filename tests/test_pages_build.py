"""Automated verification for VestLedger Cloudflare Workers + Self-Hosted Pyodide build."""

import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
BUNDLE_ZIP = PUBLIC / "python" / "vestledger_bundle.zip"
INDEX_HTML = PUBLIC / "index.html"
APP_JS = PUBLIC / "js" / "app.js"
HEADERS_FILE = PUBLIC / "_headers"
MARKET_FN = ROOT / "functions" / "api" / "market.js"
CF_WORKER = ROOT / "src" / "worker.js"
WRANGLER_TOML = ROOT / "wrangler.toml"
WORKER_JS = PUBLIC / "js" / "py-worker.js"
BRIDGE_JS = PUBLIC / "js" / "pyodide-bridge.js"
PYODIDE_DIR = PUBLIC / "pyodide"
FAVICON_32 = PUBLIC / "assets" / "favicon-32.png"
APPLE_ICON = PUBLIC / "assets" / "apple-touch-icon.png"
LOGO_PNG = PUBLIC / "assets" / "logo.png"


SAMPLE_IBKR_CSV = (
    "Statement,Header,Field Name,Field Value\n"
    'Statement,Data,Period,"January 1, 2025 - December 31, 2025"\n'
    "Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Price Currency,Gross Amount ,Commission,Net Amount\n"
    "Transaction History,Data,2025-02-10,U1234567,APPLE INC,Buy,AAPL,2,200.00,USD,-400.00,-1.00,-401.00\n"
)


class TestPagesBuild(unittest.TestCase):
    def test_required_files_exist(self) -> None:
        for path in (
            BUNDLE_ZIP,
            INDEX_HTML,
            APP_JS,
            HEADERS_FILE,
            MARKET_FN,
            CF_WORKER,
            WRANGLER_TOML,
            WORKER_JS,
            BRIDGE_JS,
            FAVICON_32,
            APPLE_ICON,
            LOGO_PNG,
            PYODIDE_DIR / "pyodide.js",
            PYODIDE_DIR / "pyodide.asm.js",
            PYODIDE_DIR / "pyodide.asm.wasm",
            PYODIDE_DIR / "python_stdlib.zip",
            PYODIDE_DIR / "pyodide-lock.json",
            PYODIDE_DIR / "pypdf-6.21.4-py3-none-any.whl",
        ):
            self.assertTrue(path.is_file(), f"Missing required file: {path}")

    def test_optimized_web_icons(self) -> None:
        self.assertLess(FAVICON_32.stat().st_size, 15_000)
        self.assertLess(LOGO_PNG.stat().st_size, 50_000)
        self.assertLess(APPLE_ICON.stat().st_size, 80_000)

    def test_self_hosted_pypdf_wheel_valid(self) -> None:
        whl = PYODIDE_DIR / "pypdf-6.21.4-py3-none-any.whl"
        with zipfile.ZipFile(whl, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("pypdf/__init__.py", names)
            self.assertIn("pypdf/_reader.py", names)

    def test_bundle_zip_contents_and_syntax(self) -> None:
        with zipfile.ZipFile(BUNDLE_ZIP, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("vestledger/__init__.py", names)
            self.assertIn("vestledger/pipeline.py", names)
            self.assertIn("vestledger/schedule_fa.py", names)
            self.assertIn("vestledger/export_xlsx.py", names)
            self.assertIn("vestledger/report_html.py", names)
            self.assertIn("vestledger/itr_reader.py", names)
            self.assertIn("vestledger/parsers/fidelity.py", names)
            self.assertIn("vestledger/parsers/morgan_stanley.py", names)
            self.assertIn("vestledger/parsers/ibkr.py", names)
            self.assertNotIn("vestledger/desktop.py", names)

            for name in names:
                if name.endswith(".py"):
                    source = zf.read(name).decode("utf-8")
                    compile(source, name, "exec")

    def test_unpacked_bundle_parses_and_exports(self) -> None:
        """Simulate Pyodide MEMFS unpack: import vestledger from ZIP, parse CSV, export HTML & XLSX."""
        with tempfile.TemporaryDirectory(prefix="vl_pages_test_") as tmp:
            app_dir = Path(tmp) / "app"
            with zipfile.ZipFile(BUNDLE_ZIP, "r") as zf:
                zf.extractall(app_dir)

            csv_path = Path(tmp) / "ibkr_2025.csv"
            csv_path.write_text(SAMPLE_IBKR_CSV, encoding="utf-8")

            saved_path = list(sys.path)
            saved_mods = {k: v for k, v in sys.modules.items() if k == "vestledger" or k.startswith("vestledger.")}
            try:
                for k in list(saved_mods):
                    sys.modules.pop(k, None)
                sys.path.insert(0, str(app_dir))

                import vestledger.market_data as vl_md
                import vestledger.paths as vl_paths
                from vestledger.export_xlsx import export_schedule_fa_xlsx
                from vestledger.pipeline import parse_pdf_files
                from vestledger.report_html import generate_html

                cache_dir = Path(tmp) / "cache"
                cache_dir.mkdir(parents=True, exist_ok=True)
                vl_paths.CACHE_DIR = cache_dir
                vl_md.CACHE_DIR = cache_dir
                vl_md.SBI_CACHE_FILE = cache_dir / "sbi_ttbr_usd.csv"
                vl_md.SEC_TICKERS_CACHE = cache_dir / "sec_tickers.json"

                def _offline_get(url: str, timeout: int = 15) -> bytes:
                    raise OSError("offline unit test")

                vl_md.http_get = _offline_get

                res = parse_pdf_files([str(csv_path)], refresh_rates=False)
                self.assertEqual(res.get("primary_ticker"), "AAPL")
                self.assertEqual(len(res.get("statements") or []), 1)
                self.assertIsNotNone(res.get("schedule_fa"))

                html_out = generate_html(res)
                self.assertIn("AAPL", html_out)
                self.assertIn("<html", html_out.lower())

                xlsx_path = Path(tmp) / "out.xlsx"
                export_schedule_fa_xlsx(res["schedule_fa"], str(xlsx_path))
                self.assertTrue(xlsx_path.is_file())
                self.assertGreater(xlsx_path.stat().st_size, 1000)
                with zipfile.ZipFile(xlsx_path, "r") as xzf:
                    self.assertIn("xl/workbook.xml", xzf.namelist())
            finally:
                for k in [m for m in sys.modules if m == "vestledger" or m.startswith("vestledger.")]:
                    sys.modules.pop(k, None)
                sys.modules.update(saved_mods)
                sys.path[:] = saved_path

    def test_index_html_strict_csp_cache_busting_and_external_js(self) -> None:
        html = INDEX_HTML.read_text(encoding="utf-8")
        # External cache-busted scripts, zero inline <script> blocks
        self.assertRegex(html, r'src="/js/pyodide-bridge\.js\?v=[0-9a-f]{10}"')
        self.assertRegex(html, r'src="/js/app\.js\?v=[0-9a-f]{10}"')
        self.assertRegex(html, r'data-worker="/js/py-worker\.js\?v=[0-9a-f]{10}&bundle=')
        self.assertNotIn("<script>", html)
        # Strict CSP: no CDN, no PyPI, no unsafe-inline/unsafe-eval in script-src
        self.assertIn("script-src 'self' 'wasm-unsafe-eval'", html)
        self.assertNotIn("cdn.jsdelivr.net", html)
        self.assertNotIn("pypi.org", html)
        self.assertNotIn("files.pythonhosted.org", html)
        self.assertNotIn("'unsafe-eval'", html)
        self.assertIn("/assets/favicon-32.png", html)
        self.assertIn("/assets/apple-touch-icon.png", html)
        self.assertNotIn("../assets/", html)
        # No localStorage in app.js
        app_src = APP_JS.read_text(encoding="utf-8")
        self.assertNotIn("localStorage.", app_src)
        self.assertIn("sessionStorage.", app_src)

    def test_index_html_has_every_element_app_js_uses(self) -> None:
        """Catches a broken sync that cuts off part of the page (e.g. a missing faA3Body)."""
        html = INDEX_HTML.read_text(encoding="utf-8")
        app_src = APP_JS.read_text(encoding="utf-8")
        ids_in_html = set(re.findall(r'id="([^"]+)"', html))
        used = set(re.findall(r'\$\("([A-Za-z0-9_-]+)"\)', app_src))
        self.assertEqual(sorted(used - ids_in_html), [], "app.js uses ids that index.html lacks")
        # Nothing but the closing tags may follow the external scripts
        tail = html.split('<script src="/js/app.js?v=', 1)[1].split("</script>", 1)[1]
        self.assertEqual(tail.strip(), "</body>\n</html>")

    def test_worker_bootstrap_python_compiles(self) -> None:
        """BOOTSTRAP_PY is a JS template literal: a bare \\n inside it breaks the Python source."""
        src = WORKER_JS.read_text(encoding="utf-8")
        m = re.search(r"const BOOTSTRAP_PY = `([\s\S]*?)`;", src)
        self.assertIsNotNone(m)
        body = m.group(1)
        self.assertNotIn("${", body)
        # Apply JS template-literal escapes the browser applies before Python sees the code
        py_src = re.sub(r"\\(.)", lambda mm: {"n": "\n", "t": "\t"}.get(mm.group(1), mm.group(1)), body)
        compile(py_src, "BOOTSTRAP_PY", "exec")

    def test_headers_security_directives(self) -> None:
        hdrs = HEADERS_FILE.read_text(encoding="utf-8")
        self.assertIn("Strict-Transport-Security:", hdrs)
        self.assertIn("X-Frame-Options: DENY", hdrs)
        self.assertIn("X-Content-Type-Options: nosniff", hdrs)
        self.assertIn("Referrer-Policy: no-referrer", hdrs)
        self.assertIn("Cross-Origin-Opener-Policy: same-origin", hdrs)
        self.assertIn("Cross-Origin-Resource-Policy: same-origin", hdrs)
        self.assertIn("script-src 'self' 'wasm-unsafe-eval'", hdrs)
        self.assertNotIn("cdn.jsdelivr.net", hdrs)
        self.assertNotIn("pypi.org", hdrs)
        self.assertNotIn("'unsafe-eval'", hdrs)
        self.assertIn("frame-ancestors 'none'", hdrs)
        self.assertIn("upgrade-insecure-requests", hdrs)

    def test_market_function_hardening(self) -> None:
        src = MARKET_FN.read_text(encoding="utf-8")
        self.assertIn("isSameOriginRequest", src)
        self.assertIn("isLocalDevHost", src)
        self.assertIn("MARKET_RATE_LIMITER", src)
        self.assertIn("readBoundedBody", src)
        self.assertIn("getReader", src)
        self.assertIn('ticker.includes("..")', src)
        self.assertIn("!upstreamType", src)
        self.assertIn("Strict-Transport-Security", src)
        self.assertIn("caches.default", src)
        self.assertNotIn('params.get("url")', src)
        self.assertNotIn('get("refresh")', src)
        self.assertNotIn('get("period2")', src)
        self.assertNotIn("upstream.status", src)

    def test_worker_hardening_and_memory_safety(self) -> None:
        src = WORKER_JS.read_text(encoding="utf-8")
        self.assertIn('PYODIDE_BASE = "/pyodide/"', src)
        self.assertIn("pypdf-6.21.4-py3-none-any.whl", src)
        self.assertNotIn("cdn.jsdelivr.net", src)
        self.assertIn("_validate_sbi_csv", src)
        self.assertIn("_EXPORT_HTML_CSP", src)
        self.assertIn("_MAX_TOTAL_BYTES", src)
        self.assertIn("hashlib.sha256", src)
        self.assertIn('b"%PDF-"', src)
        self.assertIn("account_overrides", src)
        self.assertIn("finally {", src)

    def test_cloudflare_worker_config(self) -> None:
        wrangler = WRANGLER_TOML.read_text(encoding="utf-8")
        self.assertIn('main = "src/worker.js"', wrangler)
        self.assertIn("preview_urls = false", wrangler)
        self.assertIn('directory = "./public"', wrangler)
        self.assertIn('run_worker_first = ["/api/*"]', wrangler)
        self.assertIn("[[ratelimits]]", wrangler)
        self.assertIn('name = "MARKET_RATE_LIMITER"', wrangler)
        cf_worker = CF_WORKER.read_text(encoding="utf-8")
        self.assertIn("/api/market", cf_worker)
        self.assertIn("handleMarketGet", cf_worker)


if __name__ == "__main__":
    unittest.main()
