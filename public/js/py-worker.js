/* VestLedger Pyodide Web Worker (Self-Hosted Edition)
 *
 * Runs the unmodified vestledger Python engine + self-hosted pypdf==6.21.4 wheel
 * completely inside browser WebAssembly memory (MEMFS). Zero third-party CDNs or
 * PyPI fetches are used at runtime; no statement PDFs, CSVs, or ITR JSONs ever
 * leave the user's device.
 *
 * Security & memory controls:
 *  - Self-hosted Pyodide v0.27.5 (/pyodide/) and pypdf==6.21.4 wheel
 *  - Magic-byte / full-file /Encrypt / UTF-8 / JSON validation before MEMFS write
 *  - SBI TTBR exchange-rate sanity check (bounds + single-day jump guard)
 *  - Strict CSP meta tag injected into exported HTML reports
 *  - SHA-256 deduplication and 150 MB total in-memory upload cap
 *  - try/finally PyProxy .destroy() everywhere to prevent WASM memory leaks
 */
"use strict";

const PYODIDE_BASE = "/pyodide/";
const PYPDF_WHEEL_URL = "/pyodide/pypdf-6.21.4-py3-none-any.whl";
const _params = new URLSearchParams(self.location.search || "");
// Only a same-origin path under /python/ is accepted for the engine bundle.
const _bundleParam = _params.get("bundle") || "";
const BUNDLE_URL = /^\/python\/[A-Za-z0-9_.-]+\.zip(\?v=[0-9a-f]{1,64})?$/.test(_bundleParam)
  ? _bundleParam
  : "/python/vestledger_bundle.zip";

let pyodide = null;
let initPromise = null;

// Python errors arrive with a full traceback; show the user only the last line
// ("ValueError: x.pdf: not a valid PDF file.") and drop the "ValueError: " prefix.
function cleanError(err) {
  const text = String((err && err.message) ? err.message : err).trim();
  const last = text.split("\n").filter((l) => l.trim()).pop() || text;
  return last.replace(/^[A-Za-z_.]*(Error|Exception): /, "");
}

function postStatus(message) {
  self.postMessage({ type: "status", message });
}

/**
 * Synchronous XHR helper exposed to Python as `_vl_sync_http_get(url)`.
 * Returns a Uint8Array of response bytes or throws on disallowed host / HTTP error.
 */
self._vl_sync_http_get = function (rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS URLs are allowed");
  }

  let fetchUrl = null;
  const host = parsed.hostname.toLowerCase();

  if (host === "raw.githubusercontent.com") {
    if (!parsed.pathname.startsWith("/sahilgupta/sbi-fx-ratekeeper/")) {
      throw new Error("Disallowed GitHub path");
    }
    fetchUrl = rawUrl;
  } else if (host === "query1.finance.yahoo.com") {
    if (parsed.pathname.startsWith("/v8/finance/chart/")) {
      const ticker = decodeURIComponent(parsed.pathname.slice("/v8/finance/chart/".length));
      fetchUrl = `/api/market?source=yahoo_chart&ticker=${encodeURIComponent(ticker)}`;
    } else if (parsed.pathname === "/v1/finance/search") {
      const q = parsed.searchParams.get("q") || "";
      fetchUrl = `/api/market?source=yahoo_search&q=${encodeURIComponent(q)}`;
    } else {
      throw new Error("Disallowed Yahoo Finance path");
    }
  } else if (host === "www.sec.gov") {
    if (parsed.pathname === "/files/company_tickers.json") {
      fetchUrl = "/api/market?source=sec_tickers";
    } else {
      throw new Error("Disallowed SEC path");
    }
  } else if (host === "data.sec.gov") {
    const m = parsed.pathname.match(/^\/submissions\/CIK(\d{1,10})\.json$/);
    if (!m) {
      throw new Error("Disallowed SEC submissions path");
    }
    fetchUrl = `/api/market?source=sec_submissions&cik=${encodeURIComponent(m[1])}`;
  } else {
    throw new Error("Blocked disallowed URL host: " + host);
  }

  const xhr = new XMLHttpRequest();
  xhr.open("GET", fetchUrl, false); // synchronous inside Dedicated Web Worker
  xhr.responseType = "arraybuffer";
  xhr.send(null);

  if (xhr.status < 200 || xhr.status >= 300) {
    throw new Error(`HTTP ${xhr.status} fetching ${host}`);
  }
  return new Uint8Array(xhr.response);
};

const BOOTSTRAP_PY = `
import csv
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import uuid
import zipfile
from pathlib import Path
from js import _vl_sync_http_get

APP_DIR = Path("/app")
UPLOAD_DIR = Path("/tmp/vl_uploads")
CACHE_DIR_MEM = Path("/tmp/vl_cache")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR_MEM.mkdir(parents=True, exist_ok=True)

_EXPORT_HTML_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; style-src \\'unsafe-inline\\'">'

def _validate_sbi_csv(raw: bytes) -> None:
    """Sanity-check SBI USD->INR TT Buying Rate CSV against corrupt or tampered data."""
    text = raw.decode("utf-8", errors="ignore")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError("SBI FX CSV is empty or missing headers.")
    tt_col = next((c for c in reader.fieldnames if "tt" in c.lower() and "buy" in c.lower()), None)
    if not tt_col:
        raise ValueError("SBI FX CSV is missing TT BUY column.")
    vals = []
    for row in reader:
        raw_v = (row.get(tt_col) or "").strip().replace(",", "")
        if not raw_v:
            continue
        try:
            v = float(raw_v)
        except ValueError:
            continue
        if v <= 0:
            continue
        if not (35.0 <= v <= 180.0):
            raise ValueError(f"SBI FX rate out of sanity range (35..180 INR/USD): {v}")
        vals.append(v)
    if len(vals) < 100:
        raise ValueError("SBI FX CSV has unexpectedly few rows.")
    # Guard against massive single-day corruption (>15% jumps on >5% of rows)
    jumps = sum(1 for a, b in zip(vals, vals[1:]) if abs(b - a) / max(a, 1.0) > 0.15)
    if jumps > max(5, len(vals) * 0.05):
        raise ValueError("SBI FX CSV failed continuity sanity check.")

def _unpack_bundle(bundle_bytes, pypdf_whl_bytes):
    APP_DIR.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(bytes(pypdf_whl_bytes))) as zf:
        zf.extractall(APP_DIR)
    with zipfile.ZipFile(io.BytesIO(bytes(bundle_bytes))) as zf:
        zf.extractall(APP_DIR)
    if str(APP_DIR) not in sys.path:
        sys.path.insert(0, str(APP_DIR))

    import vestledger.paths as vl_paths
    import vestledger.market_data as vl_md
    vl_paths.CACHE_DIR = CACHE_DIR_MEM
    vl_md.CACHE_DIR = CACHE_DIR_MEM
    vl_md.SBI_CACHE_FILE = CACHE_DIR_MEM / "sbi_ttbr_usd.csv"
    vl_md.SEC_TICKERS_CACHE = CACHE_DIR_MEM / "sec_tickers.json"

    def _browser_http_get(url: str, timeout: int = 15) -> bytes:
        res = _vl_sync_http_get(url)
        try:
            data = res.to_bytes()
        except AttributeError:
            data = bytes(res.to_py())
        if "SBI_REFERENCE_RATES_USD.csv" in url:
            _validate_sbi_csv(data)
        return data

    vl_md.http_get = _browser_http_get

_EMPTY_STATE = {
    "primary_ticker": "STOCK",
    "statements": [],
    "trades": [],
    "grants": [],
    "dividends": [],
    "open_lots": [],
    "yearly_balances": {},
    "missing_periods": [],
    "duplicates": [],
    "schedule_fa": None,
    "warnings": [],
}

_DIV_FILTERS = {"all", "stock", "mmkt"}
_ALLOWED_EXTS = {".pdf", ".csv", ".json"}
_ALLOWED_STATUSES = {"Beneficial Owner", "Owner", "Beneficiary"}
_MAX_FILES = 120
_MAX_FILE_BYTES = 25 * 1024 * 1024
_MAX_TOTAL_BYTES = 150 * 1024 * 1024

_files = {}          # file_id -> Path
_file_sizes = {}     # file_id -> int
_file_hashes = {}    # file_id -> sha256 hex
_hash_to_id = {}     # sha256 hex -> file_id
_path_to_id = {}     # str(Path) -> file_id
_total_bytes = 0
_last_result = None

def _safe_name(raw_name: str) -> str:
    base = Path(raw_name or "statement.pdf").name
    cleaned = re.sub(r"[^A-Za-z0-9._ -]", "_", base).strip(" .")
    if not cleaned:
        cleaned = "statement.pdf"
    ext = Path(cleaned).suffix.lower()
    if ext not in _ALLOWED_EXTS:
        raise ValueError(f"Unsupported file type: {ext or 'none'}")
    return cleaned[:120]

def _validate_file_content(safe_name: str, raw: bytes) -> None:
    ext = Path(safe_name).suffix.lower()
    if ext == ".pdf":
        if b"%PDF-" not in raw[:1024]:
            raise ValueError(f"{safe_name}: not a valid PDF file.")
        # /Encrypt sits in the trailer at the END of most PDFs, so search the whole file.
        if b"/Encrypt" in raw:
            locked = False
            try:
                from pypdf import PdfReader
                reader = PdfReader(io.BytesIO(raw))
                if reader.is_encrypted and int(reader.decrypt("")) == 0:
                    locked = True
            except Exception:
                pass
            if locked:
                raise ValueError(f"{safe_name}: PDF is password-protected; unlock it before loading.")
    elif ext == ".json":
        try:
            text = raw.decode("utf-8-sig")
            parsed = json.loads(text)
        except Exception:
            raise ValueError(f"{safe_name}: invalid UTF-8 or malformed JSON file.")
        if not isinstance(parsed, (dict, list)):
            raise ValueError(f"{safe_name}: JSON must be an object or array.")
    elif ext == ".csv":
        try:
            raw[:65536].decode("utf-8-sig")
        except UnicodeDecodeError:
            try:
                raw[:65536].decode("latin-1")
            except Exception:
                raise ValueError(f"{safe_name}: unreadable CSV encoding.")

def _clean_str(val, max_len=240) -> str:
    if val is None:
        return ""
    s = re.sub(r"[\\x00-\\x1f\\x7f]", " ", str(val)).strip()
    return s[:max_len]

def _sanitize_account_overrides(raw_ov) -> dict:
    if not raw_ov:
        return {}
    if isinstance(raw_ov, str):
        if len(raw_ov) > 32768:
            return {}
        try:
            raw_ov = json.loads(raw_ov)
        except Exception:
            return {}
    if not isinstance(raw_ov, dict):
        return {}
    out = {}
    for k, v in list(raw_ov.items())[:50]:
        key = _clean_str(k, 120)
        if not key or not isinstance(v, dict):
            continue
        entry = {}
        d = _clean_str(v.get("opening_date"), 20)
        if d:
            entry["opening_date"] = d
        st = _clean_str(v.get("status"), 40)
        if st in _ALLOWED_STATUSES:
            entry["status"] = st
        if entry:
            out[key] = entry
    return out

def _extract_entity_config(payload: dict) -> dict:
    cfg = {
        "entity_address": _clean_str(payload.get("entity_address")),
        "entity_zip": _clean_str(payload.get("entity_zip"), 20),
        "account_opening_date": _clean_str(payload.get("account_opening_date"), 20),
        "status": _clean_str(payload.get("account_status"), 40),
    }
    ov = _sanitize_account_overrides(payload.get("account_overrides"))
    if ov:
        cfg["account_overrides"] = ov
    return cfg

def _sanitize_for_client(res: dict) -> dict:
    out = dict(res)
    stmts = []
    for st in res.get("statements") or []:
        copy = dict(st)
        p = str(copy.get("path") or "")
        if p in _path_to_id:
            copy["path"] = _path_to_id[p]
        stmts.append(copy)
    out["statements"] = stmts
    return out

def vl_add_file(name: str, data_buf) -> str:
    global _total_bytes
    if len(_files) >= _MAX_FILES:
        raise ValueError(f"Session file limit reached ({_MAX_FILES} files).")
    try:
        raw = data_buf.to_bytes()
    except AttributeError:
        raw = bytes(data_buf.to_py())
    if not raw:
        raise ValueError(f"{name}: file is empty.")
    if len(raw) > _MAX_FILE_BYTES:
        raise ValueError(f"{name}: exceeds 25 MB limit.")

    safe = _safe_name(name)
    digest = hashlib.sha256(raw).hexdigest()
    if digest in _hash_to_id:
        return _hash_to_id[digest]

    if _total_bytes + len(raw) > _MAX_TOTAL_BYTES:
        raise ValueError("Total session memory limit (150 MB) exceeded. Remove older files or click Clear.")

    _validate_file_content(safe, raw)

    file_id = uuid.uuid4().hex[:16]
    dest = UPLOAD_DIR / f"{file_id}_{safe}"
    dest.write_bytes(raw)
    _files[file_id] = dest
    _file_sizes[file_id] = len(raw)
    _file_hashes[file_id] = digest
    _hash_to_id[digest] = file_id
    _path_to_id[str(dest)] = file_id
    _total_bytes += len(raw)
    return file_id

def vl_parse(payload_json: str, refresh_rates: bool = False) -> str:
    global _last_result
    payload = json.loads(payload_json or "{}")
    if not _files:
        _last_result = None
        return json.dumps(_EMPTY_STATE)
    from vestledger.pipeline import parse_pdf_files
    paths = [str(p) for p in _files.values()]
    res = parse_pdf_files(
        paths,
        refresh_rates=refresh_rates,
        entity_config=_extract_entity_config(payload),
    )
    _last_result = res
    return json.dumps(_sanitize_for_client(res))

def vl_remove(file_id: str, payload_json: str) -> str:
    global _total_bytes
    p = _files.pop(file_id, None)
    sz = _file_sizes.pop(file_id, 0)
    digest = _file_hashes.pop(file_id, None)
    if digest:
        _hash_to_id.pop(digest, None)
    _total_bytes = max(0, _total_bytes - sz)
    if p is not None:
        _path_to_id.pop(str(p), None)
        try:
            p.unlink()
        except OSError:
            pass
    return vl_parse(payload_json, refresh_rates=False)

def vl_clear() -> str:
    global _last_result, _total_bytes
    for p in list(_files.values()):
        try:
            p.unlink()
        except OSError:
            pass
    _files.clear()
    _file_sizes.clear()
    _file_hashes.clear()
    _hash_to_id.clear()
    _path_to_id.clear()
    _total_bytes = 0
    _last_result = None
    return json.dumps(_EMPTY_STATE)

def vl_export_html(payload_json: str) -> str:
    if not _last_result:
        raise ValueError("No statements loaded yet.")
    payload = json.loads(payload_json or "{}")
    div_filter = str(payload.get("filter", "all"))
    from vestledger.report_html import generate_html
    html = generate_html(
        _last_result,
        include_accrued_cash=bool(payload.get("accrued", True)),
        div_filter=div_filter if div_filter in _DIV_FILTERS else "all",
        include_grants=bool(payload.get("grants", True)),
    )
    if "Content-Security-Policy" not in html and "<head>" in html:
        html = html.replace("<head>", "<head>\\n" + _EXPORT_HTML_CSP, 1)
    return html

def vl_export_xlsx() -> bytes:
    if not _last_result or not _last_result.get("schedule_fa"):
        raise ValueError("No Schedule FA data available to export.")
    from vestledger.export_xlsx import export_schedule_fa_xlsx
    fd, tmp_path = tempfile.mkstemp(prefix="vl_fa_", suffix=".xlsx", dir="/tmp")
    os.close(fd)
    try:
        export_schedule_fa_xlsx(_last_result["schedule_fa"], tmp_path)
        return Path(tmp_path).read_bytes()
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
`;

async function ensureInitialized() {
  if (pyodide) return pyodide;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    postStatus("Loading self-hosted Python runtime (~13 MB, cached by browser)…");
    importScripts(PYODIDE_BASE + "pyodide.js");

    const py = await self.loadPyodide({ indexURL: PYODIDE_BASE });

    postStatus("Loading PDF reader & VestLedger engine…");
    const [bundleResp, pypdfResp] = await Promise.all([
      fetch(BUNDLE_URL),
      fetch(PYPDF_WHEEL_URL)
    ]);
    if (!bundleResp.ok) {
      throw new Error(`Failed to load VestLedger bundle (HTTP ${bundleResp.status})`);
    }
    if (!pypdfResp.ok) {
      throw new Error(`Failed to load self-hosted pypdf wheel (HTTP ${pypdfResp.status})`);
    }
    const [bundleBuf, pypdfBuf] = await Promise.all([
      bundleResp.arrayBuffer(),
      pypdfResp.arrayBuffer()
    ]);

    await py.runPythonAsync(BOOTSTRAP_PY);
    const unpack = py.globals.get("_unpack_bundle");
    try {
      unpack(new Uint8Array(bundleBuf), new Uint8Array(pypdfBuf));
    } finally {
      unpack.destroy();
    }

    pyodide = py;
    postStatus("Ready (100% in-browser)");
    return py;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  const { id, type } = msg;

  try {
    if (type === "init") {
      await ensureInitialized();
      self.postMessage({ id, ok: true, result: { ready: true } });
      return;
    }

    const py = await ensureInitialized();

    if (type === "uploadAndParse") {
      const files = msg.files || [];
      const failed = [];
      let added = 0;

      const addFile = py.globals.get("vl_add_file");
      try {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          postStatus(`Reading ${i + 1}/${files.length}: ${f.name}…`);
          try {
            addFile(f.name, new Uint8Array(f.buffer));
            added++;
          } catch (e) {
            const reason = cleanError(e);
            failed.push(reason.startsWith(f.name) ? reason : `${f.name}: ${reason}`);
          }
        }
      } finally {
        addFile.destroy();
      }

      let state = null;
      if (added > 0) {
        postStatus("Parsing statements & fetching SBI TTBR / prices…");
        const parseFn = py.globals.get("vl_parse");
        let rawJson;
        try {
          rawJson = parseFn(JSON.stringify(msg.entity || {}), false);
        } finally {
          parseFn.destroy();
        }
        state = JSON.parse(rawJson);
      }

      self.postMessage({ id, ok: true, result: { state, failed, added } });
      return;
    }

    if (type === "recompute" || type === "refreshRates") {
      postStatus(
        type === "refreshRates"
          ? "Refreshing SBI TTBR & stock prices…"
          : "Recalculating Schedule FA…"
      );
      const parseFn = py.globals.get("vl_parse");
      let rawJson;
      try {
        rawJson = parseFn(JSON.stringify(msg.payload || {}), type === "refreshRates");
      } finally {
        parseFn.destroy();
      }
      self.postMessage({ id, ok: true, result: JSON.parse(rawJson) });
      return;
    }

    if (type === "remove") {
      postStatus("Updating statements…");
      const removeFn = py.globals.get("vl_remove");
      let rawJson;
      try {
        rawJson = removeFn(String(msg.fileId || ""), JSON.stringify(msg.payload || {}));
      } finally {
        removeFn.destroy();
      }
      self.postMessage({ id, ok: true, result: JSON.parse(rawJson) });
      return;
    }

    if (type === "clear") {
      const clearFn = py.globals.get("vl_clear");
      let rawJson;
      try {
        rawJson = clearFn();
      } finally {
        clearFn.destroy();
      }
      self.postMessage({ id, ok: true, result: JSON.parse(rawJson) });
      return;
    }

    if (type === "exportHtml") {
      const expFn = py.globals.get("vl_export_html");
      let html;
      try {
        html = expFn(JSON.stringify(msg.payload || {}));
      } finally {
        expFn.destroy();
      }
      self.postMessage({ id, ok: true, result: { html } });
      return;
    }

    if (type === "exportXlsx") {
      const expFn = py.globals.get("vl_export_xlsx");
      let pyBytes;
      try {
        pyBytes = expFn();
      } finally {
        expFn.destroy();
      }
      let u8;
      try {
        u8 = new Uint8Array(pyBytes.toJs());
      } finally {
        pyBytes.destroy();
      }
      self.postMessage({ id, ok: true, result: { buffer: u8.buffer } }, [u8.buffer]);
      return;
    }

    throw new Error("Unknown worker message type: " + type);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: cleanError(err)
    });
  }
};
