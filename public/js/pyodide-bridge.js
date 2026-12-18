/* VestLedger Pyodide Bridge (Cloudflare Pages Edition)
 *
 * Implements window.pywebview.api.dispatch for the existing ui/index.html
 * by delegating all PDF/CSV/ITR parsing and Schedule FA computation to a
 * local WebAssembly Python worker (/js/py-worker.js).
 */
(function () {
  "use strict";

  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  // Same limits as the Python side; checked here first so a huge folder drop is never
  // read into browser memory before Python can refuse it.
  const MAX_BATCH_BYTES = 150 * 1024 * 1024;
  const MAX_BATCH_FILES = 120;
  const CLEARED = "Cleared";
  const EMPTY_STATE = {
    primary_ticker: "STOCK", statements: [], trades: [], grants: [], dividends: [],
    open_lots: [], yearly_balances: {}, missing_periods: [], duplicates: [],
    schedule_fa: null, warnings: []
  };
  let worker = null;
  let reqSeq = 0;
  const pending = new Map();
  let runtimeReady = false;
  let initError = null;
  let activeOps = 0;
  let lastEntityPayload = {};

  function setLoadingText(msg) {
    const el = document.getElementById("dzLoading");
    if (!el) return;
    const span = el.querySelector("span:last-child");
    if (span) span.textContent = msg;
  }

  function setRuntimeChip(text, ready, isErr) {
    const chip = document.getElementById("vlModeChip");
    if (!chip) return;
    chip.textContent = text;
    if (isErr) {
      chip.style.cssText = "background:#fef2f2;color:#b91c1c;border-color:#fecaca;";
    } else if (ready) {
      chip.style.cssText = "background:#f0fdfa;color:#0f766e;border-color:#99f6e4;";
    } else {
      chip.style.cssText = "background:#fffbeb;color:#b45309;border-color:#fde68a;";
    }
  }

  function beginLoading(msg) {
    activeOps++;
    if (msg) setLoadingText(msg);
    if (window.onNativeLoading) window.onNativeLoading(true);
  }

  function endLoading() {
    activeOps = Math.max(0, activeOps - 1);
    if (activeOps === 0) {
      setLoadingText("Parsing PDFs & updating rates…");
      if (window.onNativeLoading) window.onNativeLoading(false);
    }
  }

  function showError(msg) {
    // Work cancelled by Clear is not an error worth showing.
    if (msg === CLEARED || (msg && msg.message === CLEARED)) return;
    if (window.onNativeError) window.onNativeError(msg);
  }

  function applyState(data) {
    if (window.onNativeState) window.onNativeState(data);
  }

  function wipeSessionStorage() {
    try {
      const toRemove = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith("vl_")) toRemove.push(k);
      }
      for (const k of toRemove) sessionStorage.removeItem(k);
    } catch (_) {}
  }

  function resolveWorkerUrl() {
    const meta = document.querySelector('meta[name="vl-assets"]');
    if (meta && meta.dataset.worker) {
      return meta.dataset.worker;
    }
    return "/js/py-worker.js";
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(resolveWorkerUrl());
    worker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === "status") {
        setLoadingText(msg.message);
        if (!runtimeReady) {
          setRuntimeChip("Loading Python…", false, false);
        }
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || "Worker error"));
      }
    };
    worker.onerror = (err) => {
      const msg = (err && err.message) ? err.message : "Python worker crashed";
      initError = msg;
      setRuntimeChip("Runtime Error", false, true);
      showError(msg + " The Python runtime will restart on your next action; please load your files again.");
      // A crashed Pyodide (e.g. out of memory) stays broken, so drop it and start fresh next time.
      discardWorker(msg);
    };
    return worker;
  }

  // Ends the worker, which frees ALL of its memory (WebAssembly heap, in-memory files,
  // parsed results). Used for Clear, so no statement data stays in the tab.
  function discardWorker(reason) {
    const w = worker;
    worker = null;
    runtimeReady = false;
    if (w) {
      try { w.terminate(); } catch (_) {}
    }
    for (const [, entry] of pending) {
      entry.reject(new Error(reason || "Python runtime restarted"));
    }
    pending.clear();
  }

  function callWorker(type, payload, transferables) {
    const w = ensureWorker();
    const id = ++reqSeq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const msg = Object.assign({ id, type }, payload || {});
      if (transferables && transferables.length) {
        w.postMessage(msg, transferables);
      } else {
        w.postMessage(msg);
      }
    });
  }

  function startWarmup() {
    callWorker("init")
      .then(() => {
        runtimeReady = true;
        initError = null;
        setRuntimeChip("100% In-Browser · Private", true, false);
      })
      .catch((err) => {
        if (err && err.message === CLEARED) return;
        initError = err.message || String(err);
        setRuntimeChip("Runtime Error", false, true);
        showError("Failed to initialize in-browser Python runtime: " + initError);
      });
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function isSupportedFile(file) {
    const name = (file && file.name || "").toLowerCase();
    return name.endsWith(".pdf") || name.endsWith(".csv") || name.endsWith(".json");
  }

  async function processFiles(fileList, entityPayload) {
    const all = Array.from(fileList || []);
    const files = all.filter(isSupportedFile);
    if (!files.length) {
      showError("No supported .pdf, .csv, or ITR .json files found in selection.");
      return;
    }

    beginLoading(
      runtimeReady
        ? `Reading ${files.length} file(s) locally…`
        : "Finishing Python runtime setup in your browser…"
    );

    try {
      const payloadFiles = [];
      const transferables = [];
      const preFailed = [];

      let batchBytes = 0;
      for (const f of files) {
        if (f.size > MAX_FILE_BYTES) {
          preFailed.push(`${f.name}: exceeds 25 MB limit`);
          continue;
        }
        if (payloadFiles.length >= MAX_BATCH_FILES || batchBytes + f.size > MAX_BATCH_BYTES) {
          preFailed.push(`${f.name}: skipped (limit is ${MAX_BATCH_FILES} files / 150 MB per load)`);
          continue;
        }
        batchBytes += f.size;
        const buf = await f.arrayBuffer();
        payloadFiles.push({ name: f.name, buffer: buf });
        transferables.push(buf);
      }

      if (payloadFiles.length > 0) {
        const res = await callWorker(
          "uploadAndParse",
          { files: payloadFiles, entity: entityPayload || {} },
          transferables
        );
        runtimeReady = true;
        setRuntimeChip("100% In-Browser · Private", true, false);
        if (res && res.state) {
          applyState(res.state);
        }
        const allFailed = preFailed.concat((res && res.failed) || []);
        if (allFailed.length) {
          showError(`Some files could not be read: ${allFailed.join("; ")}`);
        }
      } else if (preFailed.length) {
        showError(`Files skipped: ${preFailed.join("; ")}`);
      }
    } catch (err) {
      showError(err.message || String(err));
    } finally {
      endLoading();
    }
  }

  let fileInput = null;
  let folderInput = null;

  function ensureInputs() {
    if (!fileInput) {
      fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.multiple = true;
      fileInput.accept = ".pdf,.csv,.json,application/pdf,text/csv,application/json";
      fileInput.style.display = "none";
      fileInput.addEventListener("change", () => {
        if (fileInput.files && fileInput.files.length) {
          processFiles(fileInput.files, lastEntityPayload);
        }
        fileInput.value = "";
      });
      document.body.appendChild(fileInput);
    }
    if (!folderInput) {
      folderInput = document.createElement("input");
      folderInput.type = "file";
      folderInput.multiple = true;
      folderInput.setAttribute("webkitdirectory", "");
      folderInput.setAttribute("directory", "");
      folderInput.style.display = "none";
      folderInput.addEventListener("change", () => {
        if (folderInput.files && folderInput.files.length) {
          processFiles(folderInput.files, lastEntityPayload);
        }
        folderInput.value = "";
      });
      document.body.appendChild(folderInput);
    }
  }

  function readEntry(entry) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((f) => resolve([f]), () => resolve([]));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const collected = [];
        const readBatch = () => {
          reader.readEntries(async (entries) => {
            if (!entries.length) {
              resolve(collected);
              return;
            }
            for (const child of entries) {
              const nested = await readEntry(child);
              collected.push(...nested);
            }
            readBatch();
          }, () => resolve(collected));
        };
        readBatch();
      } else {
        resolve([]);
      }
    });
  }

  async function extractDroppedFiles(dataTransfer) {
    const items = dataTransfer.items;
    if (items && items.length && typeof items[0].webkitGetAsEntry === "function") {
      const files = [];
      const entries = [];
      for (let i = 0; i < items.length; i++) {
        const entry = items[i].webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      for (const entry of entries) {
        const nested = await readEntry(entry);
        files.push(...nested);
      }
      return files;
    }
    return Array.from(dataTransfer.files || []);
  }

  function setupDragAndDrop() {
    const overlay = document.createElement("div");
    overlay.id = "vlDropOverlay";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:9999;background:rgba(15,118,110,0.14);backdrop-filter:blur(3px);" +
      "border:3px dashed #0f766e;display:none;align-items:center;justify-content:center;pointer-events:none;";
    overlay.innerHTML =
      '<div style="background:#fff;padding:18px 28px;border-radius:14px;box-shadow:0 12px 32px rgba(15,23,42,0.16);' +
      'font-size:15px;font-weight:600;color:#0f766e;">Drop PDF, CSV, or ITR JSON files (or folders) — processed 100% locally in your browser</div>';
    document.body.appendChild(overlay);

    let dragDepth = 0;
    const dz = document.getElementById("dropzone");

    document.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      dragDepth++;
      overlay.style.display = "flex";
      if (dz) dz.classList.add("dragover");
    });

    document.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });

    document.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        overlay.style.display = "none";
        if (dz) dz.classList.remove("dragover");
      }
    });

    document.addEventListener("drop", async (e) => {
      e.preventDefault();
      dragDepth = 0;
      overlay.style.display = "none";
      if (dz) dz.classList.remove("dragover");
      if (!e.dataTransfer) return;
      const files = await extractDroppedFiles(e.dataTransfer);
      if (files.length) {
        processFiles(files, lastEntityPayload);
      }
    });
  }

  function injectPrivacyBadge() {
    const sub = document.querySelector(".brand .sub");
    if (!sub || document.getElementById("vlModeChip")) return;
    const badge = document.createElement("span");
    badge.id = "vlModeChip";
    badge.className = "chip";
    badge.title =
      "Your broker statements are parsed 100% inside your browser using WebAssembly Python (Pyodide). " +
      "Files never leave your device. Only public stock tickers & SBI FX rates are fetched.";
    sub.appendChild(badge);
    setRuntimeChip(runtimeReady ? "100% In-Browser · Private" : "Loading Python…", runtimeReady, false);
  }

  async function dispatch(payload) {
    if (!payload || typeof payload !== "object") return;
    const action = payload.action;
    lastEntityPayload = {
      entity_address: payload.entity_address || "",
      entity_zip: payload.entity_zip || "",
      account_opening_date: payload.account_opening_date || "",
      account_status: payload.account_status || "",
      account_overrides: payload.account_overrides || ""
    };

    try {
      if (action === "ready") {
        return;
      } else if (action === "pickFiles") {
        ensureInputs();
        fileInput.click();
      } else if (action === "pickFolder") {
        ensureInputs();
        folderInput.click();
      } else if (action === "remove") {
        beginLoading("Updating statements…");
        try {
          const data = await callWorker("remove", {
            fileId: payload.path || "",
            payload
          });
          applyState(data);
        } finally {
          endLoading();
        }
      } else if (action === "clear") {
        wipeSessionStorage();
        // Terminate the worker instead of only deleting files inside it: this releases
        // the whole WebAssembly heap, so no statement bytes linger in memory.
        discardWorker(CLEARED);
        applyState(JSON.parse(JSON.stringify(EMPTY_STATE)));
        setRuntimeChip("Loading Python…", false, false);
        startWarmup();
      } else if (action === "recompute") {
        beginLoading("Recalculating Schedule FA…");
        try {
          const data = await callWorker("recompute", { payload });
          applyState(data);
        } finally {
          endLoading();
        }
      } else if (action === "refreshRates") {
        beginLoading("Refreshing SBI TTBR & stock prices…");
        try {
          const data = await callWorker("refreshRates", { payload });
          applyState(data);
        } finally {
          endLoading();
        }
      } else if (action === "exportHtml") {
        const res = await callWorker("exportHtml", { payload });
        const blob = new Blob([res.html], { type: "text/html; charset=utf-8" });
        triggerDownload(blob, "VestLedger_Summary.html");
      } else if (action === "exportXlsx") {
        const res = await callWorker("exportXlsx");
        const blob = new Blob([res.buffer], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        });
        triggerDownload(blob, "Schedule_FA_All_Years.xlsx");
      } else if (action === "quit") {
        return;
      }
    } catch (err) {
      showError(err.message || String(err));
    }
  }

  window.pywebview = { api: { dispatch } };

  document.addEventListener("DOMContentLoaded", () => {
    ensureInputs();
    setupDragAndDrop();
    injectPrivacyBadge();
    const quitBtn = document.getElementById("btnQuit");
    if (quitBtn) quitBtn.style.display = "none";
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        const closeErr = document.querySelector('[data-note-action="close-error"]');
        if (closeErr) closeErr.click();
      }
    });
    startWarmup();
  });
})();
