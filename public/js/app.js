let state = { primary_ticker: "STOCK", statements: [], trades: [], grants: [], dividends: [], open_lots: [], schedule_fa: null, warnings: [] };
let divFilter = "all";
let faYear = "all";
let faCurrency = "both";
const $ = (id) => document.getElementById(id);

function getEntityConfig(ticker) {
  const tkr = (ticker || state.primary_ticker || "").toUpperCase();
  const suffix = tkr && tkr !== "STOCK" ? "_" + tkr : "";
  try {
    return {
      entity_address: sessionStorage.getItem("vl_entity_address" + suffix) || "",
      entity_zip: sessionStorage.getItem("vl_entity_zip" + suffix) || "",
      // One opening date / status used to be applied to every account; each
      // account now has its own (account_overrides), so these stay empty.
      account_opening_date: "",
      account_status: "",
      account_overrides: sessionStorage.getItem(ACCT_OVERRIDES_KEY) || ""
    };
  } catch (_) {
    return { entity_address: "", entity_zip: "", account_opening_date: "", account_status: "", account_overrides: "" };
  }
}

// Per-account Table A2 opening date and status, keyed "<broker>|<account>".
const ACCT_OVERRIDES_KEY = "vl_acct_overrides";
function loadAcctOverrides() {
  try { return JSON.parse(sessionStorage.getItem(ACCT_OVERRIDES_KEY) || "{}") || {}; } catch (_) { return {}; }
}

function renderAccounts(accounts) {
  const ov = loadAcctOverrides();
  const statuses = ["Beneficial Owner", "Owner", "Beneficiary"];
  $("acctBar").classList.toggle("hidden", !accounts || !accounts.length);
  $("faAcctBody").innerHTML = (accounts || []).map(a => {
    const o = ov[a.key] || {};
    const dateVal = o.opening_date || "";
    const st = o.status || a.status || "Beneficial Owner";
    return `<tr data-key="${esc(a.key)}">
      <td>${esc(a.broker)}</td><td>${esc(a.account)}</td>
      <td><input type="text" class="acct-open" placeholder="${esc(fmtDate(a.first_statement_date))}" value="${esc(dateVal)}" style="width:105px;" /></td>
      <td><select class="acct-status">${statuses.map(x => `<option value="${esc(x)}"${x === st ? " selected" : ""}>${esc(x)}</option>`).join("")}</select></td>
      <td class="muted">${esc(a.opening_date_source)}${a.opening_date_source !== "first loaded statement" ? ` (${esc(fmtDate(a.opening_date))})` : ""}</td>
    </tr>`;
  }).join("");
}

function collectAcctOverrides() {
  const out = {};
  document.querySelectorAll("#faAcctBody tr[data-key]").forEach(tr => {
    const key = tr.dataset.key;
    const d = tr.querySelector(".acct-open").value.trim();
    const st = tr.querySelector(".acct-status").value;
    const o = {};
    if (d) o.opening_date = d;
    if (st && st !== "Beneficial Owner") o.status = st;
    if (Object.keys(o).length) out[key] = o;
  });
  return out;
}

function syncEntityInputs(ticker, faMeta) {
  const cfg = getEntityConfig(ticker);
  $("inpEntityAddress").value = cfg.entity_address || (faMeta && faMeta.entity_address) || "";
  $("inpEntityZip").value = cfg.entity_zip || (faMeta && faMeta.entity_zip) || "";
  renderAccounts(faMeta && faMeta.accounts);
}

function fmtDate(iso) {
  if (!iso) return "—";
  const s = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}`;
  }
  return s;
}

// Formatters coerce to Number so a stray string can never reach innerHTML.
function fmtInr(v) {
  if (v === null || v === undefined) return "—";
  v = Number(v);
  const r = Math.round(v);
  return (r < 0 ? "-₹" : "₹") + Math.abs(r).toLocaleString("en-IN");
}

function fmtUsd(v, showSign = false) {
  if (v === null || v === undefined) return "—";
  v = Number(v);
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (showSign) return v > 0 ? `+$${abs}` : (v < 0 ? `-$${abs}` : "$0.00");
  return v < 0 ? `-$${abs}` : `$${abs}`;
}

function fmtQty(v) {
  if (v === null || v === undefined) return "—";
  v = Number(v);
  if (Math.abs(v - Math.round(v)) < 1e-6) return Math.round(v).toLocaleString("en-US");
  return v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

// Empty cells show a faint dash so the eye skips them.
const softDashes = (html) => html.replace(/>—</g, '><span class="nil">—</span><');

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function decodeBase64Utf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function setLoading(flag) { $("dzLoading").classList.toggle("hidden", !flag); }

function postNative(payload) {
  const enriched = Object.assign({}, payload, getEntityConfig());
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge) {
    window.webkit.messageHandlers.bridge.postMessage(enriched);
  } else if (window.pywebview && window.pywebview.api && window.pywebview.api.dispatch) {
    window.pywebview.api.dispatch(enriched);
  }
}

window.onNativeLoading = (flag) => setLoading(!!flag);
window.onNativeState = (data) => { state = data; render(); };
window.onNativeStateB64 = (b64) => {
  try {
    state = JSON.parse(decodeBase64Utf8(b64));
    render();
  } catch (err) {
    window.onNativeError("Failed to decode state payload: " + err.message);
  }
};
window.onNativeError = (msg) => {
  $("warningsBox").classList.remove("hidden");
  $("warningsBox").innerHTML = `<div class="warnings-head"><span><strong>Error:</strong> ${esc(msg)}</span>` +
    `<button class="note-link" data-note-action="close-error" title="Close">Close</button></div>`;
};
window.onNativeErrorB64 = (b64) => {
  try {
    window.onNativeError(decodeBase64Utf8(b64));
  } catch (_) {
    window.onNativeError("An unexpected error occurred.");
  }
};

function clearAll() { postNative({ action: "clear" }); }

// ---- Notes (parser warnings): user can dismiss individual notes or all of them.
// Dismissed notes are remembered by their text, so they stay hidden after re-parsing
// until the user restores them. Nothing here changes any calculation.
const DISMISSED_NOTES_KEY = "vl_dismissed_notes";
function loadDismissedNotes() {
  try {
    const arr = JSON.parse(sessionStorage.getItem(DISMISSED_NOTES_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch (_) { return new Set(); }
}
let dismissedNotes = loadDismissedNotes();
function saveDismissedNotes() {
  try { sessionStorage.setItem(DISMISSED_NOTES_KEY, JSON.stringify([...dismissedNotes])); } catch (_) {}
}
let visibleNotes = [];
// Notes start collapsed so they don't push the dashboard down; the choice is remembered.
const NOTES_OPEN_KEY = "vl_notes_open";
let notesOpen = (() => { try { return sessionStorage.getItem(NOTES_OPEN_KEY) === "1"; } catch (_) { return false; } })();
// Display only (dismissal still uses the full text): a note that starts with a statement's
// long file name is labelled by broker and statement period instead, and ISO dates
// are shown as dd-mm-yyyy.
const BROKER_SHORT = { "Interactive Brokers": "IBKR", "Morgan Stanley": "MS" };
const shortBroker = (b) => BROKER_SHORT[b] || b || "";
function shortNote(w) {
  let text = String(w);
  const m = text.match(/^(.+?\.(?:pdf|csv)):\s*/i);
  if (m) {
    const st = (state.statements || []).find(x => x.filename === m[1]);
    let label;
    if (st) label = `${shortBroker(st.broker)} ${fmtDate(st.period_start)} → ${fmtDate(st.period_end)}`.trim();
    else if (/fidelity/i.test(m[1])) label = "Fidelity " + (m[1].match(/:([0-9a-f]{8})/i) || ["", "PDF"])[1];
    else label = m[1].length > 36 ? m[1].slice(0, 16) + "…" + m[1].slice(-14) : m[1];
    text = `${label}: ` + text.slice(m[0].length);
  }
  return text
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "$3-$2-$1")
    .replace(/Morgan Stanley/g, "MS").replace(/Interactive Brokers/g, "IBKR")
    // Common long explanations, shortened (wording only; no facts dropped)
    .replace(/\s*—\s*the statement lists only the net shares deposited \(no Stock Option and Award Activity\), so gross units and shares withheld for tax are not stated; the release-date price is used as the vest FMV/i,
      " — net shares only (gross and tax shares not stated); FMV = release price")
    .replace(/; the release date is used as the acquisition date and the release FMV as cost/i, "; release date and FMV used")
    .replace(/\s*—\s*vest date not stated in the statement, so the settlement date is used as the acquisition date; cost (\$[\d.,]+)\/share taken from the statement's Total Cost Basis/i,
      " — no vest date, settlement date used; cost $1/sh from statement")
    .replace(/\s*—\s*(?:confirm|verify)(?: gross units and FMV)? against payslip\/Form 16\.?/gi, ". Check payslip/Form 16.");
}
function renderNotes() {
  const all = (state.warnings || []).map(w => String(w));
  visibleNotes = all.filter(w => !dismissedNotes.has(w));
  const hiddenCount = all.length - visibleNotes.length;
  const box = $("warningsBox");
  if (visibleNotes.length) {
    box.classList.remove("hidden");
    box.classList.toggle("open", notesOpen);
    box.innerHTML = `<div class="warnings-head"><button class="note-toggle" data-note-action="toggle" aria-expanded="${notesOpen}">` +
      `<span class="caret">▶</span> ${visibleNotes.length} note${visibleNotes.length > 1 ? "s" : ""} to review</button>` +
      `<button class="note-link" data-note-action="dismiss-all" title="Hide all notes">Dismiss all</button></div><ul>` +
      visibleNotes.map((w, i) => `<li><span>${esc(shortNote(w))}</span>` +
        `<button class="note-x" data-note-idx="${i}" title="Dismiss this note" aria-label="Dismiss this note">×</button></li>`).join("") +
      `</ul>`;
  } else {
    box.classList.add("hidden");
    box.innerHTML = "";
  }
  const restore = $("notesRestore");
  if (hiddenCount > 0) {
    restore.classList.remove("hidden");
    restore.innerHTML = `${hiddenCount} note${hiddenCount > 1 ? "s" : ""} dismissed` +
      `<button data-note-action="restore" title="Show dismissed notes again">Show again</button>`;
  } else {
    restore.classList.add("hidden");
    restore.innerHTML = "";
  }
}
$("warningsBox").addEventListener("click", (ev) => {
  const x = ev.target.closest(".note-x");
  if (x) {
    const note = visibleNotes[Number(x.dataset.noteIdx)];
    if (note !== undefined) { dismissedNotes.add(note); saveDismissedNotes(); renderNotes(); }
    return;
  }
  const btn = ev.target.closest("[data-note-action]");
  if (!btn) return;
  if (btn.dataset.noteAction === "toggle") {
    notesOpen = !notesOpen;
    try { sessionStorage.setItem(NOTES_OPEN_KEY, notesOpen ? "1" : "0"); } catch (_) {}
    renderNotes();
  } else if (btn.dataset.noteAction === "dismiss-all") {
    visibleNotes.forEach(n => dismissedNotes.add(n));
    saveDismissedNotes();
    renderNotes();
  } else if (btn.dataset.noteAction === "close-error") {
    renderNotes();
  }
});
$("notesRestore").addEventListener("click", (ev) => {
  if (!ev.target.closest("[data-note-action='restore']")) return;
  dismissedNotes = new Set();
  saveDismissedNotes();
  renderNotes();
});

function render() {
  const hasStmts = state.statements.length > 0;
  const ticker = state.primary_ticker || "STOCK";
  $("btnFilterStock").textContent = ticker !== "STOCK" ? `Stock (${ticker})` : "Stock";
  $("btnExport").disabled = !hasStmts;
  $("btnClear").disabled = !hasStmts && state.warnings.length === 0;
  $("dashboard").classList.toggle("hidden", !hasStmts);
  $("dropzone").classList.toggle("hidden", hasStmts);

  if (hasStmts) {
    const first = fmtDate(state.statements[0].period_start);
    const last = fmtDate(state.statements[state.statements.length - 1].period_end);
    $("statusSub").textContent = `${state.statements.length} statement(s) · ${first} to ${last}`;
  } else {
    $("statusSub").textContent = "Add periodic Stock Plan Services Report PDFs to begin";
  }

  const missing = state.missing_periods || [];
  const dups = state.duplicates || [];

  if (missing.length) {
    const first = fmtDate(state.statements[0]?.period_start);
    const last = fmtDate(state.statements[state.statements.length - 1]?.period_end);
    $("missingBanner").classList.remove("hidden");
    $("missingBanner").innerHTML = `<strong>Missing Statement Period(s) between ${esc(first)} and ${esc(last)} (${missing.length}):</strong><ul>` +
      missing.map(m => `<li><strong>${esc(fmtDate(m.start))} → ${esc(fmtDate(m.end))}</strong> (${m.days} days)</li>`).join("") + `</ul>`;
  } else {
    $("missingBanner").classList.add("hidden");
  }

  if (dups.length) {
    $("dupBanner").classList.remove("hidden");
    $("dupBanner").innerHTML = `<strong>Duplicate Statement(s) Skipped (${dups.length}):</strong><ul>` +
      dups.map(d => `<li><strong>${esc(fmtDate(d.period_start))} → ${esc(fmtDate(d.period_end))}</strong> — ${esc(d.filename)}</li>`).join("") + `</ul>`;
  } else {
    $("dupBanner").classList.add("hidden");
  }

  if (hasStmts && !missing.length && !dups.length) {
    const first = fmtDate(state.statements[0].period_start);
    const last = fmtDate(state.statements[state.statements.length - 1].period_end);
    $("okBanner").classList.remove("hidden");
    $("okBanner").innerHTML = `<strong>Continuous coverage (${esc(first)} → ${esc(last)})</strong> — No missing periods or duplicate statements detected.`;
    $("coverageChip").classList.remove("hidden");
    $("coverageChip").textContent = "Continuous coverage";
    $("coverageChip").title = `${first} → ${last}: no missing periods or duplicate statements`;
  } else {
    $("okBanner").classList.add("hidden");
    $("coverageChip").classList.add("hidden");
  }

  renderNotes();

  if (!hasStmts) return;
  renderKPIs();
  renderTrades();
  renderDividends();
  renderScheduleFA();
  renderIndiaTax();
  renderBmaTest();
  renderFastDs();
  renderFastDsCheck();
  renderStatements();
}

function getFilteredDividends() {
  const incAccrued = $("chkAccrued").checked;
  return state.dividends.filter(d => {
    if (!incAccrued && d.category === "RSU Accrued Cash") return false;
    if (divFilter === "stock") return d.category === "Stock" || d.category === "RSU Accrued Cash";
    if (divFilter === "mmkt") return d.category === "Money Market";
    return true;
  });
}

function renderKPIs() {
  const buys = state.trades.filter(t => t.action !== "Sell");
  const sells = state.trades.filter(t => t.action === "Sell");
  const netBought = buys.reduce((s, t) => s + t.quantity, 0);
  const grossVested = buys.reduce((s, t) => s + (t.gross_vested || t.quantity), 0);
  const soldQty = sells.reduce((s, t) => s + t.quantity, 0);
  const realized = sells.reduce((s, t) => s + (t.realized_gain || 0), 0);

  const incAccrued = $("chkAccrued").checked;
  const divs = state.dividends.filter(d => !d.excluded_from_totals && d.category !== "RSU Accrued Cash");
  const grossDiv = divs.reduce((s, d) => s + d.gross_amount, 0);
  const taxDiv = divs.reduce((s, d) => s + d.tax_withheld, 0);
  const netDiv = divs.reduce((s, d) => s + d.net_amount, 0);

  const ps = state.portfolio_summary || {};
  const cashSplit = (ps.cash_by_broker || []).map(c => `${shortBroker(c.broker)}: ${fmtUsd(c.cash)}`).join(" · ");

  $("kpiStrip").innerHTML = `
    <div class="kpi"><div class="label">Total Account Value</div><div class="val">${fmtUsd(ps.total_value)}</div><div class="hint">Stocks: ${fmtUsd(ps.stock_value)} · Cash: ${fmtUsd(ps.cash_value)}</div></div>
    <div class="kpi"><div class="label">Cash Holdings</div><div class="val">${fmtUsd(ps.cash_value)}</div><div class="hint">${esc(cashSplit || 'Across loaded accounts')}</div></div>
    <div class="kpi"><div class="label">Shares Vested / Bought</div><div class="val">${fmtQty(netBought)}</div><div class="hint">${fmtQty(grossVested)} gross units</div></div>
    <div class="kpi"><div class="label">Shares Sold</div><div class="val">${fmtQty(soldQty)}</div><div class="hint">${sells.length} sale${sells.length === 1 ? "" : "s"} · Realized: <span class="${realized >= 0 ? 'pos' : 'neg'}">${fmtUsd(realized, true)}</span></div></div>
    <div class="kpi"><div class="label">Gross Dividends</div><div class="val">${fmtUsd(grossDiv)}</div><div class="hint">Tax: ${fmtUsd(taxDiv)} · Net: ${fmtUsd(netDiv)}</div></div>
    ${maxAssetsKpi()}
  `;
  renderMaxAssetsDetail();
}

// ---- Ledger columns: the user can show/hide columns; the choice is saved in sessionStorage.
const LEDGER_COLS = [
  { key: "date", label: "Date", locked: true },
  { key: "type", label: "Type" },
  { key: "ticker", label: "Ticker" },
  { key: "details", label: "Details", title: "Grant, vest, FIFO lot and broker details" },
  { key: "bought", label: "Bought / Vested", num: true },
  { key: "withheld", label: "Withheld", num: true, title: "Shares withheld or sold to cover tax at vest" },
  { key: "net", label: "Net Shares", num: true, title: "Shares of this ticker held after the row, and the change" },
  { key: "price", label: "Price / FMV", num: true },
  { key: "cost", label: "Cost Basis", num: true },
  { key: "value", label: "Value / Proceeds", num: true },
  { key: "fee", label: "Fee", num: true },
  { key: "gain", label: "Realized Gain", num: true },
  { key: "cash", label: "Cash", num: true, title: "Cash held in the account after the row" },
  { key: "acct", label: "Account Value", num: true, title: "Stocks plus cash after the row" }
];
const LEDGER_COLS_KEY = "vl_ledger_hidden_cols";
const LEDGER_COLS_DEFAULT_HIDDEN = ["fee", "cash"];
function loadHiddenCols() {
  try {
    const raw = sessionStorage.getItem(LEDGER_COLS_KEY);
    if (raw === null) return new Set(LEDGER_COLS_DEFAULT_HIDDEN);
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : LEDGER_COLS_DEFAULT_HIDDEN);
  } catch (_) { return new Set(LEDGER_COLS_DEFAULT_HIDDEN); }
}
let hiddenCols = loadHiddenCols();
function saveHiddenCols() {
  try { sessionStorage.setItem(LEDGER_COLS_KEY, JSON.stringify([...hiddenCols])); } catch (_) {}
}
const visibleCols = () => LEDGER_COLS.filter(c => c.locked || !hiddenCols.has(c.key));

function renderColMenu() {
  const shown = visibleCols().length;
  $("colCount").textContent = `${shown}/${LEDGER_COLS.length}`;
  $("colMenu").innerHTML = `<div class="col-menu-title">Show columns</div>` +
    LEDGER_COLS.map(c => `<label class="${c.locked ? "locked" : ""}"><input type="checkbox" data-col="${c.key}"` +
      `${c.locked || !hiddenCols.has(c.key) ? " checked" : ""}${c.locked ? " disabled" : ""} /> ${esc(c.label)}</label>`).join("") +
    `<div class="col-menu-foot"><button class="ghost" data-col-action="all">Show all</button>` +
    `<button class="ghost" data-col-action="reset">Reset to default</button></div>`;
}
$("btnColumns").onclick = (ev) => {
  ev.stopPropagation();
  const menu = $("colMenu");
  const open = menu.classList.contains("hidden");
  if (open) renderColMenu();
  menu.classList.toggle("hidden", !open);
  $("btnColumns").setAttribute("aria-expanded", String(open));
};
$("colMenu").addEventListener("click", (ev) => ev.stopPropagation());
$("colMenu").addEventListener("change", (ev) => {
  const cb = ev.target.closest("input[data-col]");
  if (!cb) return;
  if (cb.checked) hiddenCols.delete(cb.dataset.col); else hiddenCols.add(cb.dataset.col);
  saveHiddenCols(); renderColMenu(); renderTrades();
});
$("colMenu").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-col-action]");
  if (!b) return;
  hiddenCols = b.dataset.colAction === "all" ? new Set() : new Set(LEDGER_COLS_DEFAULT_HIDDEN);
  saveHiddenCols(); renderColMenu(); renderTrades();
});
document.addEventListener("click", () => {
  $("colMenu").classList.add("hidden");
  $("btnColumns").setAttribute("aria-expanded", "false");
});

const NIL = `<span class="nil">—</span>`;
// Builds one ledger row from a {colKey: {html, cls}} map, keeping only visible columns.
function ledgerRow(cells, trCls) {
  const tds = visibleCols().map(c => {
    const cell = cells[c.key] || {};
    let html = cell.html;
    if (html === undefined || html === null || html === "" || html === "—") html = c.num ? NIL : "";
    const cls = [c.num ? "num" : "", cell.cls || ""].filter(Boolean).join(" ");
    return `<td${cls ? ` class="${cls}"` : ""}${cell.title ? ` title="${esc(cell.title)}"` : ""}>${html}</td>`;
  }).join("");
  return `<tr${trCls ? ` class="${trCls}"` : ""}>${tds}</tr>`;
}
// Cash is shown only when the account holds some, so $0.00 is not repeated on every row.
const cashSub = (cash) => (cash != null && Math.abs(cash) >= 0.005) ? `<div class="muted cash-sub">incl. ${fmtUsd(cash)} cash</div>` : "";
const cashCell = (cash) => (cash != null && Math.abs(cash) >= 0.005) ? fmtUsd(cash) : (cash != null ? `<span class="nil">$0</span>` : NIL);
// The FY-closing description repeats the stock/cash split already shown in the value columns.
const trimSnapshotDesc = (d) => String(d || "").replace(/\s*·\s*Stocks:\s*\$[\d,.]+\s*\+\s*Cash:\s*\$[\d,.]+\s*$/, "");

// Highest total foreign assets on any day (all accounts: shares x that day's close + cash),
// computed in vestledger/schedule_fa.py from the same end-of-day balances as Table A2.
function maxAssetsKpi() {
  const m = state.schedule_fa && state.schedule_fa.max_foreign_assets;
  if (!m) return "";
  const parts = Object.entries(m.peak_by_account || {});
  const tip = `Highest end-of-day value of all foreign accounts from ${fmtDate(m.from_date)} to ${fmtDate(m.to_date)} ` +
    `(${m.days_evaluated} days, cut-off ${fmtDate(m.cutoff_date || "2026-03-31")}): shares × that day's closing price + cash, ` +
    `including dividends and sale proceeds while they stay in the account.` +
    (parts.length > 1 ? " Split: " + parts.map(([k, v]) => `${k}: ${fmtUsd(v)}`).join(", ") + "." : "") +
    (m.peak_ttbr ? ` INR at SBI TT buy rate ${m.peak_ttbr} (${fmtDate(m.peak_ttbr_date)}).` : "");
  const inrLine = m.peak_inr != null ? ` · ${fmtInr(m.peak_inr)}` : "";
  const inrPeak = (m.inr_peak_date && m.inr_peak_date !== m.peak_date && m.inr_peak_inr != null)
    ? `<div class="hint">Highest in ₹: ${fmtInr(m.inr_peak_inr)} on ${esc(fmtDate(m.inr_peak_date))}</div>` : "";
  return `<div class="kpi clickable" id="maxAssetsKpi" title="${esc(tip)}"><div class="label">Max Foreign Assets</div>` +
    `<div class="val">${fmtUsd(m.peak_usd)}</div>` +
    `<div class="hint">on ${esc(fmtDate(m.peak_date))}${inrLine}</div>${inrPeak}` +
    `<div class="hint">Up to ${esc(fmtDate(m.cutoff_date || "2026-03-31"))}</div>` +
    `<div class="more">${maxDetailOpen ? "Hide breakup ▴" : "Show breakup ▾"}</div></div>`;
}

// Breakup of the Max Foreign Assets day: every account, each holding (shares x that
// day's close), cash, and the INR value at the SBI TT buying rate used for the total.
const MAX_DETAIL_KEY = "vl_max_assets_detail_open";
let maxDetailOpen = (() => { try { return sessionStorage.getItem(MAX_DETAIL_KEY) === "1"; } catch (_) { return false; } })();

function maxBreakupTable(title, dateIso, usd, inr, rate, rateDt, accounts) {
  const head = `<tr><th>Account / holding</th><th class="num">Shares</th><th class="num">Close price (USD)</th>` +
    `<th>Price date</th><th class="num">Value (USD)</th><th class="num">Value (INR)</th></tr>`;
  let body = "";
  for (const a of accounts || []) {
    body += `<tr><td class="acct" colspan="6">${esc(a.account)}` +
      (a.shares_counted_from === "vest date" ? ` <span class="muted">· shares counted from vest date (not yet deposited)</span>` : "") + `</td></tr>`;
    for (const h of a.holdings || []) {
      body += `<tr><td>${esc(h.ticker)}</td><td class="num">${fmtQty(h.shares)}</td><td class="num">${fmtUsd(h.price_usd)}</td>` +
        `<td>${esc(fmtDate(h.price_date))}${h.price_date && h.price_date !== dateIso ? ` <span class="muted">(last close)</span>` : ""}</td>` +
        `<td class="num">${fmtUsd(h.value_usd)}</td><td class="num">${fmtInr(h.value_inr)}</td></tr>`;
    }
    const cashInr = (rate != null && a.cash_usd != null) ? a.cash_usd * rate : null;
    body += `<tr><td>Cash <span class="muted">(${a.cash_as_of && a.cash_as_of !== dateIso ? `unchanged since ${esc(fmtDate(a.cash_as_of))}, ` : ""}incl. dividends received)</span></td>` +
      `<td class="num"></td><td class="num"></td><td></td><td class="num">${fmtUsd(a.cash_usd)}</td><td class="num">${fmtInr(cashInr)}</td></tr>`;
    body += `<tr class="sub"><td colspan="4">${esc(a.account)} total</td><td class="num">${fmtUsd(a.total_usd)}</td><td class="num">${fmtInr(a.total_inr)}</td></tr>`;
  }
  body += `<tr class="grand"><td colspan="4">Total foreign assets on ${esc(fmtDate(dateIso))}</td><td class="num">${fmtUsd(usd)}</td><td class="num">${fmtInr(inr)}</td></tr>`;
  const rateLine = rate != null
    ? `INR = USD × SBI TT buying rate ${Number(rate).toFixed(2)} (rate of ${esc(fmtDate(rateDt))}).`
    : "No SBI TT buying rate for this date, so no INR value.";
  return `<div class="toolbar"><div><h3>${esc(title)}</h3><div class="subtitle">${esc(fmtDate(dateIso))} · ${rateLine}</div></div></div>` +
    `<div class="table-scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function renderMaxAssetsDetail() {
  const box = $("maxAssetsDetail");
  const m = state && state.schedule_fa && state.schedule_fa.max_foreign_assets;
  if (!m || !maxDetailOpen || !m.peak_breakdown) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  let html = maxBreakupTable("Max Foreign Assets: breakup", m.peak_date, m.peak_usd, m.peak_inr, m.peak_ttbr, m.peak_ttbr_date, m.peak_breakdown);
  if (m.inr_peak_breakdown && m.inr_peak_date !== m.peak_date) {
    html += `<div style="height:16px"></div>` + maxBreakupTable("Highest in INR (exchange rate moved)", m.inr_peak_date, m.inr_peak_usd,
      m.inr_peak_inr, m.inr_peak_ttbr, m.inr_peak_ttbr_date, m.inr_peak_breakdown);
  }
  html += `<div class="foot">Highest end-of-day total of all foreign accounts from ${esc(fmtDate(m.from_date))} to ${esc(fmtDate(m.to_date))} ` +
    `(${Number(m.days_evaluated)} days). Each day: shares held × that day's closing price + cash in the account. ` +
    `Dividends count as cash from the day they are paid (after tax withheld) while they stay in the account; reinvested dividends count as shares.</div>`;
  box.innerHTML = html;
  box.classList.remove("hidden");
}

$("kpiStrip").addEventListener("click", (ev) => {
  if (!ev.target.closest("#maxAssetsKpi")) return;
  const onTab = !$("panel-fastds").classList.contains("hidden");
  maxDetailOpen = onTab ? !maxDetailOpen : true;
  try { sessionStorage.setItem(MAX_DETAIL_KEY, maxDetailOpen ? "1" : "0"); } catch (_) {}
  showTab("fastds");
  renderKPIs();
  if (maxDetailOpen) $("maxAssetsDetail").scrollIntoView({ behavior: "smooth", block: "start" });
});

function renderTrades() {
  const cols = visibleCols();
  const ncol = cols.length;
  const showCashCol = cols.some(c => c.key === "cash");
  $("tradesHead").innerHTML = `<tr>` + cols.map(c =>
    `<th${c.num ? ' class="num"' : ""}${c.title ? ` title="${esc(c.title)}"` : ""}>${esc(c.label)}</th>`).join("") + `</tr>`;
  if (!$("colMenu").classList.contains("hidden")) renderColMenu(); else $("colCount").textContent = `${ncol}/${LEDGER_COLS.length}`;

  let gtSTC = 0;
  // The separate Sell row (if any) that sold this vest's tax shares.
  const stcSellFor = (v) => state.trades.find(t => t.action === "Sell" && t.sell_to_cover &&
    t.ticker === v.ticker && t.sell_to_cover_vest === (v.vest_date || v.date) &&
    Math.abs((t.quantity || 0) - v.sold_to_cover) < 1e-6) || null;
  const netCell = (r, change) => {
    const total = r.ticker_shares_after ?? r.shares_after;
    return total != null ? `<strong>${fmtQty(total)}</strong><div class="muted">${change}</div>` : change;
  };
  // Under Account Value, the cash line appears only when cash changed since the last row
  // (and on closing rows), so the same figure is not repeated down the table.
  let lastCash = null;
  const acctCell = (value, cash, always = false) => {
    if (value == null) return "";
    let sub = "";
    if (!showCashCol && cash != null) {
      const changed = lastCash == null || Math.abs(cash - lastCash) >= 0.005;
      if (changed || always) sub = cashSub(cash);
      lastCash = cash;
    }
    return `<strong>${fmtUsd(value)}</strong>${sub}`;
  };
  const ticker = state.primary_ticker || "STOCK";
  const showGrants = $("chkGrants").checked;
  const showCashTxs = $("chkCashTxs").checked;
  const rows = [...state.trades];
  if (showGrants) {
    for (const g of state.grants) {
      rows.push({
        date: g.date, year: g.year, action: "RSU Grant", ticker: g.ticker || ticker,
        grant_date: g.grant_date, grant_id: g.grant_id, quantity: g.quantity,
        gross_vested: g.quantity, withheld_shares: null, price: null, fmv: null,
        cost_basis: null, value: null, fee: null, realized_gain: null, fifo_lots: []
      });
    }
  }
  if (showCashTxs) {
    for (const c of (state.cash_transactions || [])) {
      rows.push({
        date: c.date, year: c.year, action: c.action, ticker: c.ticker || "USD",
        broker: c.broker, description: c.description,
        quantity: null, gross_vested: null, withheld_shares: null, price: null, fmv: null,
        cost_basis: null, value: c.amount, fee: null, realized_gain: null, fifo_lots: [],
        account_value: c.account_value, cash_total: c.cash_total
      });
    }
  }
  for (const s of (state.fy_snapshots || [])) {
    rows.push({
      date: s.date, year: s.year, action: s.action, ticker: s.ticker || ticker,
      description: trimSnapshotDesc(s.description), quantity: null, gross_vested: null, withheld_shares: null,
      price: s.price, fmv: null, cost_basis: s.cost_basis, value: null, fee: null,
      realized_gain: null, fifo_lots: [], shares_after: s.shares_after,
      account_value: s.account_value, cash_total: s.cash_total
    });
  }
  const byYear = {};
  for (const r of rows) { (byYear[r.year] = byYear[r.year] || []).push(r); }
  const yBals = state.yearly_balances || {};
  const yearSet = new Set([
    ...Object.keys(byYear).map(Number),
    ...Object.keys(yBals).map(Number)
  ]);
  const years = Array.from(yearSet).sort((a, b) => a - b);
  if (!years.length) {
    $("tradesBody").innerHTML = `<tr><td colspan="${ncol}" class="empty">No statements loaded yet.</td></tr>`;
    return;
  }

  let html = "";
  let gtV = 0, gtW = 0, gtNB = 0, gtS = 0, gtC = 0, gtP = 0, gtG = 0;
  let prevBal = null;
  const same = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 0.005);

  for (const yr of years) {
    const list = (byYear[yr] || []).sort((a, b) =>
      a.date.localeCompare(b.date) || ((a.action === "FY Closing" ? 1 : 0) - (b.action === "FY Closing" ? 1 : 0))
    );
    const bal = yBals[String(yr)];
    const balTicker = (bal && bal.ticker) || ticker;
    let yV = 0, yW = 0, yNB = 0, yS = 0, yC = 0, yP = 0, yG = 0;
    html += `<tr class="year-row"><td colspan="${ncol}">${yr}</td></tr>`;

    // The opening row repeats last year's closing row; show it only when it adds something.
    const openRepeats = bal && prevBal && same(bal.open_shares, prevBal.end_shares) &&
      same(bal.open_value, prevBal.end_value) && same(bal.open_cash, prevBal.end_cash) &&
      (bal.open_ticker || balTicker) === (prevBal.end_ticker || prevBal.ticker || ticker);
    if (bal && !openRepeats) {
      html += ledgerRow({
        date: { html: esc(fmtDate(bal.open_date)), cls: "dt" },
        type: { html: `<span class="badge badge-bal">Opening</span>` },
        ticker: { html: esc(bal.open_ticker || balTicker) },
        details: { html: esc(bal.open_label) },
        net: { html: bal.open_shares != null ? `<strong>${fmtQty(bal.open_shares)}</strong>` : "" },
        price: { html: fmtUsd(bal.open_price) },
        cost: { html: fmtUsd(bal.open_cost_basis) },
        cash: { html: cashCell(bal.open_cash) },
        acct: { html: acctCell(bal.open_value, bal.open_cash) }
      }, "balance-row");
    }

    if (!list.length) {
      html += `<tr class="empty-year"><td colspan="${ncol}">No vesting, buying or selling in ${yr}</td></tr>`;
    }

    for (const r of list) {
      const act = r.action;
      const badge = (act === "Sell" || act === "Withdrawal") ? "badge-sell" : ((act === "RSU Grant" || act === "Deposit") ? "badge-grant" : (act === "FY Closing" ? "badge-bal" : "badge-buy"));
      const notes = [];
      if (r.broker && ((state.brokers || []).length > 1 || act === "Deposit" || act === "Withdrawal")) notes.push(shortBroker(r.broker));
      if (r.description) notes.push(r.description);
      if (r.grant_id) notes.push(r.grant_date ? `Grant ${r.grant_id} ${fmtDate(r.grant_date)}` : `Grant ${r.grant_id}`);
      if (r.vest_date && r.vest_date !== r.date) notes.push(`Vest ${fmtDate(r.vest_date)}`);
      if (r.sell_to_cover) notes.push(`Tax sale for ${fmtDate(r.sell_to_cover_vest)} vest (${fmtUsd(r.sell_to_cover_tax)})`);
      if (r.trade_date && r.trade_date !== r.date) notes.push(`Traded ${fmtDate(r.trade_date)}`);
      if (r.fifo_lots && r.fifo_lots.length) {
        notes.push("FIFO " + r.fifo_lots.map(l => `${fmtQty(l.qty)} from ${fmtDate(l.acquired_date)}`).join(", "));
      }
      if (act !== "Sell" && r.sold_to_cover) {
        const s2 = stcSellFor(r);
        if (s2) notes.push(`${fmtQty(r.sold_to_cover)} sold ${fmtDate(s2.date)} for tax`);
      }
      if (r.gain_term) notes.push(`US ${String(r.gain_term).replace(/-?term/i, "").trim() === "Short" ? "STCG" : (String(r.gain_term).replace(/-?term/i, "").trim() === "Long" ? "LTCG" : r.gain_term)}`);
      if (r.india_term) notes.push(String(r.india_term).replace(/\s*\([^)]*\)/, ""));

      let grossD = "", whD = "", netD = "";
      if (act === "Sell") {
        yS += r.quantity;
        yP += r.proceeds ?? r.value ?? 0;
        if (r.cost_basis != null) yC += r.cost_basis;
        if (r.realized_gain != null) yG += r.realized_gain;
        netD = netCell(r, `-${fmtQty(r.quantity)}`);
      } else if (act === "RSU Grant") {
        grossD = fmtQty(r.quantity);
      } else if (act === "Deposit" || act === "Withdrawal") {
        // Cash-only movement
      } else if (act === "FY Closing") {
        netD = r.shares_after != null ? `<strong>${fmtQty(r.shares_after)}</strong>` : "";
      } else {
        yV += r.gross_vested || r.quantity;
        yW += r.withheld_shares || 0;
        yNB += r.quantity;
        grossD = fmtQty(r.gross_vested || r.quantity);
        // When the tax shares were sold in a separate Sell row, all vested shares were
        // deposited first (Net +gross) and the Sell row takes them out. Showing them under
        // Withheld too would count them twice, so the vest row only points to that sale.
        const stcSell = r.sold_to_cover ? stcSellFor(r) : null;
        if (r.withheld_shares) whD = fmtQty(r.withheld_shares);
        else if (r.sold_to_cover && !stcSell) { whD = `${fmtQty(r.sold_to_cover)}<div class="muted">sold to cover</div>`; gtSTC += r.sold_to_cover; }
        else if (act === "RSU Vest") whD = "0";
        netD = netCell(r, `+${fmtQty(r.quantity)}`);
      }

      const gCls = r.realized_gain != null ? (r.realized_gain >= 0 ? "pos" : "neg") : "";
      const valDisp = (act === "Deposit" || act === "Withdrawal")
        ? `<span class="${r.value >= 0 ? 'pos' : 'neg'}"><strong>${fmtUsd(r.value, true)}</strong></span>`
        : fmtUsd(act === "Sell" ? (r.proceeds ?? r.value) : r.value);
      html += ledgerRow({
        date: { html: esc(fmtDate(r.date)), cls: "dt" },
        type: { html: `<span class="badge ${badge}">${esc(act)}</span>` },
        ticker: { html: esc(r.ticker) },
        details: notes.length
          ? { html: `<div class="clamp">${esc(notes.join(" · "))}</div>`, cls: "muted details", title: notes.join(" · ") }
          : { html: "", cls: "details" },
        bought: { html: grossD },
        withheld: { html: whD },
        net: { html: netD },
        price: { html: fmtUsd(r.fmv || r.price) },
        cost: { html: fmtUsd(r.cost_basis) },
        value: { html: valDisp },
        fee: { html: r.fee ? fmtUsd(r.fee) : "" },
        gain: { html: fmtUsd(r.realized_gain, true), cls: gCls },
        cash: { html: r.cash_total != null ? cashCell(r.cash_total) : "" },
        acct: { html: acctCell(r.account_value, r.cash_total) }
      }, act === "FY Closing" ? "balance-row" : "");
    }

    if (bal) {
      html += ledgerRow({
        date: { html: esc(fmtDate(bal.end_date)), cls: "dt" },
        type: { html: `<span class="badge badge-bal">Closing</span>` },
        ticker: { html: esc(bal.end_ticker || balTicker) },
        details: { html: esc(bal.end_label) },
        net: { html: bal.end_shares != null ? `<strong>${fmtQty(bal.end_shares)}</strong>` : "" },
        price: { html: fmtUsd(bal.end_price) },
        cost: { html: fmtUsd(bal.end_cost_basis) },
        cash: { html: cashCell(bal.end_cash) },
        acct: { html: acctCell(bal.end_value, bal.end_cash, true) }
      }, "balance-row");
      prevBal = bal;
    }

    gtV += yV; gtW += yW; gtNB += yNB; gtS += yS; gtC += yC; gtP += yP; gtG += yG;
  }
  const psLatest = state.portfolio_summary || {};
  const lastH = state.statements[state.statements.length - 1]?.holdings;
  const latestVal = psLatest.total_value ?? (lastH ? (lastH.stock_value || 0) + (lastH.core_cash || 0) : null);
  const totalCells = {
    bought: { html: fmtQty(gtV) },
    withheld: { html: fmtQty(gtW) + (gtSTC ? `<div class="muted" style="font-weight:400;">+${fmtQty(gtSTC)} sold to cover</div>` : "") },
    net: { html: `+${fmtQty(gtNB)} / -${fmtQty(gtS)}` },
    cost: { html: gtS ? fmtUsd(gtC) : "" },
    value: { html: gtS ? fmtUsd(gtP) : "" },
    gain: { html: gtS ? fmtUsd(gtG, true) : "", cls: gtG >= 0 ? "pos" : "neg" },
    cash: { html: cashCell(psLatest.cash_value) },
    acct: { html: `${fmtUsd(latestVal)}${showCashCol ? "" : cashSub(psLatest.cash_value).replace('class="muted"', 'class="muted" style="font-weight:400;"')}` }
  };
  // The label spans the leading text columns (Date is always visible, so span >= 1).
  const span = (() => { let n = 0; for (const c of cols) { if (c.num) break; n++; } return n; })();
  let totalHtml = `<tr class="total-row"><td colspan="${span}">Grand Total (all loaded years)</td>`;
  for (const c of cols.slice(span)) {
    const cell = totalCells[c.key] || {};
    const cls = ["num", cell.cls || ""].filter(Boolean).join(" ");
    totalHtml += `<td class="${cls}">${cell.html || ""}</td>`;
  }
  totalHtml += `</tr>`;
  html += totalHtml;
  $("tradesBody").innerHTML = html;
}

function renderDividends() {
  const divs = getFilteredDividends();
  const byYear = {};
  for (const d of divs) { (byYear[d.year] = byYear[d.year] || []).push(d); }
  const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);
  if (!years.length) {
    $("divsBody").innerHTML = `<tr><td colspan="6" class="empty">No dividends match the current filter.</td></tr>`;
    return;
  }

  let html = "";
  let gGross = 0, gTax = 0, gNet = 0, gCount = 0;
  const gByCtry = {};
  const taxSplit = (by) => {
    const keys = Object.keys(by).filter(k => Math.abs(by[k]) > 1e-9).sort();
    if (!keys.some(k => k !== "US")) return "";
    return `<div class="muted">${keys.map(k => `${esc(k)}: ${fmtUsd(by[k])}`).join(" · ")}</div>`;
  };
  for (const yr of years) {
    const list = byYear[yr];
    let yGross = 0, yTax = 0, yNet = 0, yCount = 0;
    const yByCtry = {};
    html += `<tr class="year-row"><td colspan="6">${yr}</td></tr>`;
    for (const d of list) {
      const counted = !d.excluded_from_totals && d.category !== "RSU Accrued Cash";
      if (counted) {
        yGross += d.gross_amount; yTax += d.tax_withheld; yNet += d.net_amount; yCount += 1;
        if (d.tax_withheld) {
          const c = d.tax_country || "US";
          yByCtry[c] = (yByCtry[c] || 0) + d.tax_withheld;
          gByCtry[c] = (gByCtry[c] || 0) + d.tax_withheld;
        }
      }
      const bCls = d.category === "Stock" ? "badge-buy" : (d.category === "RSU Accrued Cash" ? "badge-grant" : "badge-mmkt");
      const ctryTag = d.tax_withheld && d.tax_country && d.tax_country !== "US" ? ` <span class="muted">(${esc(d.tax_country)})</span>` : "";
      const noteDiv = counted ? "" : `<div class="muted">${esc(d.note || "Paid via employer payroll; not a foreign dividend, excluded from totals")}</div>`;
      html += `<tr>
        <td class="dt">${esc(fmtDate(d.date))}</td>
        <td>${esc(d.security)}</td>
        <td><span class="badge ${bCls}">${esc(d.category)}</span></td>
        <td class="num">${fmtUsd(d.gross_amount)}</td>
        <td class="num neg">${d.tax_withheld ? fmtUsd(d.tax_withheld) : "—"}${ctryTag}</td>
        <td class="num">${fmtUsd(d.net_amount)}${noteDiv}</td>
      </tr>`;
    }
    gGross += yGross; gTax += yTax; gNet += yNet; gCount += yCount;
    html += `<tr class="subtotal-row">
      <td colspan="3">${yr} Subtotal (${yCount} payouts)</td>
      <td class="num">${fmtUsd(yGross)}</td>
      <td class="num neg">${yTax ? fmtUsd(yTax) : "—"}${taxSplit(yByCtry)}</td>
      <td class="num">${fmtUsd(yNet)}</td>
    </tr>`;
  }
  html += `<tr class="total-row">
    <td colspan="3">Grand Total (${gCount} payouts)</td>
    <td class="num">${fmtUsd(gGross)}</td>
    <td class="num neg">${gTax ? fmtUsd(gTax) : "—"}${taxSplit(gByCtry)}</td>
    <td class="num">${fmtUsd(gNet)}</td>
  </tr>`;
  $("divsBody").innerHTML = softDashes(html);
}

function renderStatements() {
  $("stmtsBody").innerHTML = state.statements.map((s, idx) => {
    const h = s.holdings || {};
    return `<tr>
      <td class="dt"><strong>${esc(fmtDate(s.period_start))}</strong> → ${esc(fmtDate(s.period_end))}</td>
      <td class="muted wrap-wide">${esc(s.filename)}</td>
      <td class="num">${s.trade_count}</td>
      <td class="num">${s.dividend_count}</td>
      <td class="num">${fmtQty(h.stock_shares)}</td>
      <td class="num">${fmtUsd(h.stock_price)}</td>
      <td class="num">${fmtUsd(h.stock_cost_basis)}</td>
      <td class="num">${fmtUsd(h.core_cash)}</td>
      <td class="num">${h.unvested_units != null ? fmtQty(h.unvested_units) : "—"}</td>
      <td class="num"><button class="danger btn-remove" data-idx="${idx}" style="padding:3px 8px;font-size:11px;">Remove</button></td>
    </tr>`;
  }).join("");

  if (state.open_lots.length) {
    $("lotsBody").innerHTML = state.open_lots.map(l => `<tr>
      <td>${esc(l.ticker)}</td>
      <td class="dt">${esc(fmtDate(l.acquired_date))}</td>
      <td class="num">${fmtQty(l.orig_qty)}</td>
      <td class="num"><strong>${fmtQty(l.remaining_qty)}</strong></td>
      <td class="num">${fmtUsd(l.cost_per_share)}</td>
    </tr>`).join("");
  } else {
    $("lotsBody").innerHTML = `<tr><td colspan="5" class="empty">No open FIFO lots tracked yet.</td></tr>`;
  }
}

// XSS-safe event delegation for Remove buttons (no inline onclick)
$("stmtsBody").addEventListener("click", (ev) => {
  const btn = ev.target.closest(".btn-remove");
  if (!btn) return;
  const idx = Number(btn.dataset.idx);
  const stmt = state.statements[idx];
  if (stmt && stmt.path) {
    postNative({ action: "remove", path: stmt.path });
  }
});

$("btnAddFiles").onclick = () => postNative({ action: "pickFiles" });
$("btnAddFolder").onclick = () => postNative({ action: "pickFolder" });
$("btnClear").onclick = clearAll;
$("btnExport").onclick = () => {
  postNative({
    action: "exportHtml",
    accrued: $("chkAccrued").checked,
    grants: $("chkGrants").checked,
    filter: divFilter
  });
};
$("btnQuit").onclick = () => postNative({ action: "quit" });
$("chkGrants").onchange = () => renderTrades();
$("chkCashTxs").onchange = () => renderTrades();
$("chkAccrued").onchange = () => { renderKPIs(); renderDividends(); };

$("btnSaveEntity").onclick = () => {
  const tkr = (state.primary_ticker || "").toUpperCase();
  const suffix = tkr && tkr !== "STOCK" ? "_" + tkr : "";
  try {
    sessionStorage.setItem("vl_entity_address" + suffix, $("inpEntityAddress").value.trim());
    sessionStorage.setItem("vl_entity_zip" + suffix, $("inpEntityZip").value.trim());
    sessionStorage.setItem(ACCT_OVERRIDES_KEY, JSON.stringify(collectAcctOverrides()));
  } catch (_) {}
  postNative({ action: "recompute" });
};

document.querySelectorAll("#divFilterGroup button").forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll("#divFilterGroup button").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    divFilter = btn.dataset.filter;
    renderKPIs();
    renderDividends();
  };
});

function applyFaCurrency() {
  ["faA2Table", "faA3Table"].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.classList.toggle("hide-usd", faCurrency === "inr");
    el.classList.toggle("mode-both", faCurrency === "both");
    el.classList.toggle("hide-inr", faCurrency === "usd");
  });
}

document.querySelectorAll("#faCurrencyPills button").forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll("#faCurrencyPills button").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    faCurrency = btn.dataset.curr;
    applyFaCurrency();
  };
});

function renderScheduleFA() {
  const fa = state.schedule_fa;
  const ticker = (fa && fa.ticker) || state.primary_ticker || "STOCK";
  if (!fa || !fa.years || !fa.years.length) {
    $("faA2Body").innerHTML = `<tr><td colspan="17" class="empty">No Schedule FA data available.</td></tr>`;
    $("faA3Body").innerHTML = `<tr><td colspan="19" class="empty">No Schedule FA data available.</td></tr>`;
    return;
  }
  const meta = fa.meta || {};
  syncEntityInputs(ticker, meta);
  // Per-ticker price/address status is long, so it sits behind a "Data sources" toggle.
  const faMetaOpen = $("faMeta").querySelector("details")?.open ? " open" : "";
  $("faMeta").innerHTML =
    `SBI TT Buy Rate: ${esc(meta.sbi_status || 'unknown')} (${meta.sbi_count || 0} dates${meta.sbi_latest ? ', through ' + esc(fmtDate(meta.sbi_latest)) : ''})` +
    `<details class="meta-details"${faMetaOpen}><summary>Price and address sources</summary>` +
    `<div>Prices: ${esc(meta.price_status || 'unknown')}</div><div>HQ Address: ${esc(meta.profile_status || 'manual')}</div></details>`;

  const yrList = fa.years;
  if (faYear !== "all" && !yrList.includes(Number(faYear))) faYear = "all";
  $("faYearPills").innerHTML = `<button class="${faYear === 'all' ? 'active' : ''}" data-yr="all">All CYs</button>` +
    yrList.map(y => `<button class="${String(faYear) === String(y) ? 'active' : ''}" data-yr="${y}">CY ${y}</button>`).join("");
  $("faYearPills").querySelectorAll("button").forEach(btn => {
    btn.onclick = () => { faYear = btn.dataset.yr; renderScheduleFA(); };
  });

  const activeYears = faYear === "all" ? yrList : [Number(faYear)];

  let a2Html = "";
  for (const yr of activeYears) {
    const a2 = fa.table_a2 && fa.table_a2[String(yr)];
    if (!a2) continue;
    const draftBadge = a2.is_partial
      ? ` <span class="badge" style="background:#fef3c7;color:#92400e;margin-left:6px;">${esc(a2.coverage_label || ('DRAFT — YTD to ' + fmtDate(a2.period_end) + ' (Not for Final Filing)'))}</span>`
      : "";
    a2Html += `<tr class="year-row"><td colspan="17">CY ${yr} (${esc(a2.ay)})${draftBadge}</td></tr>`;
    for (const r of (a2.rows || [])) {
      a2Html += `<tr>
        <td class="num">${esc(r.sl_no)}</td>
        <td>${esc(r.country)}</td>
        <td>${esc(r.country_code)}</td>
        <td class="wrap"><strong>${esc(r.institution_name)}</strong></td>
        <td class="muted wrap">${esc(r.institution_address)}</td>
        <td>${esc(r.institution_zip)}</td>
        <td>${esc(r.account_number)}</td>
        <td>${esc(r.status)}</td>
        <td class="dt">${esc(fmtDate(r.opening_date))}</td>
        <td class="num col-usd">${fmtUsd(r.peak_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.peak_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.peak_usd)}</div></td>
        <td class="num col-usd">${fmtUsd(r.closing_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.closing_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.closing_usd)}</div></td>
        <td class="wrap">${esc(r.nature_of_amount)}</td>
        <td class="num col-usd">${fmtUsd(r.gross_amount_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.gross_amount_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.gross_amount_usd)}</div></td>
        <td class="muted wrap-wide">${esc(r.notes)}</td>
      </tr>`;
    }
  }
  $("faA2Body").innerHTML = softDashes(a2Html);

  let a3Html = "";
  for (const yr of activeYears) {
    const rows = (fa.table_a3 && fa.table_a3[String(yr)]) || [];
    const a2 = fa.table_a2 && fa.table_a2[String(yr)];
    const ayStr = a2 ? a2.ay : `AY ${yr+1}-${String(yr+2).slice(-2)}`;
    const draftBadge = (a2 && a2.is_partial)
      ? ` <span class="badge" style="background:#fef3c7;color:#92400e;margin-left:6px;">${esc(a2.coverage_label || ('DRAFT — YTD to ' + fmtDate(a2.period_end) + ' (Not for Final Filing)'))}</span>`
      : "";
    a3Html += `<tr class="year-row"><td colspan="19">CY ${yr} (${esc(ayStr)})${draftBadge}</td></tr>`;
    if (!rows.length) {
      a3Html += `<tr><td colspan="19" class="muted">No ${esc(ticker)} equity lots held in CY ${yr}</td></tr>`;
      continue;
    }
    let sInitU = 0, sInitI = 0, sCloseU = 0, sCloseI = 0, sDivU = 0, sDivI = 0, sProcU = 0, sProcI = 0;
    for (const r of rows) {
      sInitU += r.initial_usd || 0; sInitI += r.initial_inr || 0;
      sCloseU += r.closing_usd || 0; sCloseI += r.closing_inr || 0;
      sDivU += r.dividend_usd || 0; sDivI += r.dividend_inr || 0;
      sProcU += r.proceeds_usd || 0; sProcI += r.proceeds_inr || 0;
      a3Html += `<tr>
        <td class="num">${esc(r.sl_no)}</td>
        <td${r.notes ? ` title="${esc(r.notes)}"` : ""}>${esc(r.country)}${r.notes ? ' <span class="badge" style="background:#fef3c7;color:#92400e;">Check</span>' : ""}</td>
        <td>${esc(r.country_code) || '<span class="muted">pick in ITR</span>'}</td>
        <td class="wrap"><strong>${esc(r.entity_name)}</strong>${r.notes ? `<div class="muted">${esc(r.notes)}</div>` : ""}</td>
        <td class="muted wrap">${esc(r.entity_address)}</td>
        <td>${esc(r.entity_zip)}</td>
        <td class="wrap">${esc(r.entity_nature)}</td>
        <td class="dt">${esc(fmtDate(r.acq_date))}</td>
        <td class="num col-usd">${fmtUsd(r.initial_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.initial_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.initial_usd)}</div><div class="muted">@ ${esc(r.initial_ttbr ?? '—')}</div></td>
        <td class="num col-usd">${fmtUsd(r.peak_usd)}<div class="muted dt">${esc(fmtDate(r.peak_date))}</div></td>
        <td class="num col-inr"><strong>${fmtInr(r.peak_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.peak_usd)}</div><div class="muted dt">${esc(fmtDate(r.peak_date))} @ ${esc(r.peak_ttbr ?? '—')}</div></td>
        <td class="num col-usd">${fmtUsd(r.closing_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.closing_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.closing_usd)}</div><div class="muted">@ ${esc(r.closing_ttbr ?? '—')}</div></td>
        <td class="num col-usd">${fmtUsd(r.dividend_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.dividend_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.dividend_usd)}</div></td>
        <td>${esc(r.nature_of_income)}</td>
        <td class="num col-usd">${fmtUsd(r.proceeds_usd)}</td>
        <td class="num col-inr"><strong>${fmtInr(r.proceeds_inr)}</strong><div class="usd-sub muted">${fmtUsd(r.proceeds_usd)}</div></td>
      </tr>`;
    }
    a3Html += `<tr class="subtotal-row">
      <td colspan="8">CY ${yr} Total (${rows.length} lot${rows.length > 1 ? 's' : ''})</td>
      <td class="num col-usd">${fmtUsd(sInitU)}</td><td class="num col-inr">${fmtInr(sInitI)}<div class="usd-sub muted">${fmtUsd(sInitU)}</div></td>
      <td class="num col-usd muted" title="Lot peaks occur on different dates and are not summed">—</td><td class="num col-inr muted" title="Lot peaks occur on different dates and are not summed">—</td>
      <td class="num col-usd">${fmtUsd(sCloseU)}</td><td class="num col-inr">${fmtInr(sCloseI)}<div class="usd-sub muted">${fmtUsd(sCloseU)}</div></td>
      <td class="num col-usd">${fmtUsd(sDivU)}</td><td class="num col-inr">${fmtInr(sDivI)}<div class="usd-sub muted">${fmtUsd(sDivU)}</div></td>
      <td></td>
      <td class="num col-usd">${fmtUsd(sProcU)}</td><td class="num col-inr">${fmtInr(sProcI)}<div class="usd-sub muted">${fmtUsd(sProcU)}</div></td>
    </tr>`;
  }
  $("faA3Body").innerHTML = softDashes(a3Html);
  applyFaCurrency();
}

function renderBmaTest() {
  const b = state.schedule_fa && state.schedule_fa.bma_test;
  const rows = (b && b.years) || [];
  $("bmaCard").classList.toggle("hidden", !rows.length);
  if (!rows.length) return;
  $("bmaBody").innerHTML = softDashes(rows.map(y => `<tr>
      <td><strong>FY ${esc(y.fy)}</strong></td>
      <td class="dt">${esc(fmtDate(y.from))} → ${esc(fmtDate(y.to))}${y.partial ? ' <span class="badge" style="background:#fef3c7;color:#92400e;">Part year</span>' : ""}</td>
      <td class="dt">${esc(fmtDate(y.peak_date))}</td>
      <td class="num">${fmtUsd(y.peak_usd)}</td>
      <td class="num">${esc(y.ttbr ?? "—")}</td>
      <td class="num"><strong>${fmtInr(y.peak_inr)}</strong></td>
      <td>${y.within_limit ? '<span class="badge badge-ok">Within ₹20 lakh</span>' : '<span class="badge badge-warn">Above ₹20 lakh</span>'}</td>
    </tr>`).join(""));
  $("bmaNotes").innerHTML = (b.notes || []).map(n => esc(n)).join("<br>");
}

// ---- India Tax (FY) tab ----
let itFy = null;
function renderIndiaTax() {
  const it = state.india_tax;
  const fys = (it && it.fys) || [];
  if (!fys.length) {
    $("itFyPills").innerHTML = "";
    $("itCoverage").textContent = it && it.error ? `Could not build the tax pack: ${it.error}` : "No sales, dividends or interest found.";
    $("itKpis").innerHTML = "";
    ["itCgBody", "itPeriodBody", "itIncBody", "itFsiBody"].forEach(id => { $(id).innerHTML = ""; });
    $("itPeriodHead").innerHTML = "";
    $("itNotes").innerHTML = "";
    return;
  }
  if (!itFy || !fys.some(f => f.fy === itFy)) itFy = fys[fys.length - 1].fy;
  $("itFyPills").innerHTML = fys.map(f => `<button class="${f.fy === itFy ? "active" : ""}" data-fy="${esc(f.fy)}">FY ${esc(f.fy)}</button>`).join("");
  $("itFyPills").querySelectorAll("button").forEach(btn => { btn.onclick = () => { itFy = btn.dataset.fy; renderIndiaTax(); }; });
  const f = fys.find(x => x.fy === itFy);
  const cg = f.cg, inc = f.income, so = cg.setoff_inr;
  $("itCoverage").innerHTML = `FY ${esc(f.fy)} · AY ${esc(f.ay)} · ${esc(fmtDate(f.from))} to ${esc(fmtDate(f.to))}` +
    (f.status ? ` <span class="badge" style="background:#fef3c7;color:#92400e;margin-left:6px;">${esc(f.status)} — not final</span>` : "");

  const kpi = (label, val, hint) => `<div class="kpi"><div class="label">${esc(label)}</div><div class="val">${val}</div><div class="hint">${hint}</div></div>`;
  const carry = (so.stcl_carry_forward || 0) + (so.ltcl_carry_forward || 0);
  $("itKpis").innerHTML =
    kpi("Short-term gain (net)", fmtInr(so.net_stcg), `before set-off ${fmtInr(cg.stcg.gain_inr)} · taxed at slab rate`) +
    kpi("Long-term gain (net)", fmtInr(so.net_ltcg), `before set-off ${fmtInr(cg.ltcg.gain_inr)}` + (carry ? ` · loss to carry forward ${fmtInr(carry)}` : "")) +
    kpi("Tax on long-term gain", fmtInr(cg.ltcg_tax_estimate_inr), `${(cg.ltcg_rate * 100).toFixed(1).replace(/\.0$/, "")}% + 4% cess, no surcharge (estimate)`) +
    kpi("Dividends (gross)", fmtInr(inc.dividend.gross_inr), `${inc.dividend.count} payment(s) · ${fmtUsd(inc.dividend.gross_usd)}`) +
    kpi("Interest (gross)", fmtInr(inc.interest.gross_inr), `${inc.interest.count} payment(s) · ${fmtUsd(inc.interest.gross_usd)}`) +
    kpi("Tax withheld abroad", fmtInr(f.foreign_tax_total_inr), `claim with ${esc(f.ftc_form)} before filing the return`);

  const periods = it.period_labels || [];
  let cgHtml = f.cg_rows.map(r => `<tr>
      <td><strong>${esc(r.ticker)}</strong></td><td>${esc(shortBroker(r.broker))}</td>
      <td class="dt">${esc(fmtDate(r.acquired_date))}</td><td class="dt">${esc(fmtDate(r.sale_date))}</td>
      <td class="num">${fmtQty(r.quantity)}</td>
      <td>${r.term ? `<span class="badge ${r.term === "LTCG" ? "badge-buy" : "badge-grant"}">${esc(r.term)}</span>` : `<span class="badge badge-warn" title="${esc(r.issue || "")}">Cost unknown</span>`}${r.sell_to_cover ? ' <span class="muted">sell-to-cover</span>' : ""}</td>
      <td class="num">${fmtUsd(r.sale_value_usd)}</td><td class="num">${fmtUsd(r.expenses_usd)}</td><td class="num">${fmtUsd(r.cost_usd)}</td>
      <td class="num ${r.gain_usd >= 0 ? "pos" : "neg"}">${fmtUsd(r.gain_usd, true)}</td>
      <td class="num" title="SBI TTBR for ${esc(fmtDate(r.rate_date_target))}, published ${esc(fmtDate(r.rate_date))}">${esc(r.rate ?? "—")}<div class="muted dt">${esc(fmtDate(r.rate_date))}</div></td>
      <td class="num ${r.gain_inr >= 0 ? "pos" : "neg"}"><strong>${fmtInr(r.gain_inr)}</strong></td>
      <td class="num muted">${fmtInr(r.gain_inr_alt)}</td>
      <td class="muted">${esc(periods[r.period] || "")}</td>
    </tr>`).join("");
  if (!f.cg_rows.length) cgHtml = `<tr><td colspan="14" class="muted">No sales in FY ${esc(f.fy)}</td></tr>`;
  else {
    for (const [lbl, t] of [["Short term", cg.stcg], ["Long term", cg.ltcg]]) {
      cgHtml += `<tr class="subtotal-row"><td colspan="6">${lbl} total</td><td class="num">${fmtUsd(t.sale_value_usd)}</td><td class="num">${fmtUsd(t.expenses_usd)}</td><td class="num">${fmtUsd(t.cost_usd)}</td><td class="num">${fmtUsd(t.gain_usd, true)}</td><td></td><td class="num">${fmtInr(t.gain_inr)}</td><td class="num">${fmtInr(t.gain_inr_alt)}</td><td></td></tr>`;
    }
    cgHtml += `<tr class="total-row"><td colspan="11">After set-off in the year (short-term loss against short-term, then long-term gain)</td><td class="num">ST ${fmtInr(so.net_stcg)}<br>LT ${fmtInr(so.net_ltcg)}</td><td class="num muted">ST ${fmtInr(cg.setoff_inr_alt.net_stcg)}<br>LT ${fmtInr(cg.setoff_inr_alt.net_ltcg)}</td><td></td></tr>`;
  }
  $("itCgBody").innerHTML = softDashes(cgHtml);

  $("itPeriodHead").innerHTML = `<th>Income</th>` + periods.map(p => `<th class="num">${esc(p)}</th>`).join("") + `<th class="num">Total</th>`;
  const pRow = (lbl, vals) => `<tr><td><strong>${esc(lbl)}</strong></td>` + vals.map(v => `<td class="num">${v ? fmtInr(v) : "—"}</td>`).join("") +
    `<td class="num"><strong>${fmtInr(vals.reduce((a, b) => a + (b || 0), 0))}</strong></td></tr>`;
  $("itPeriodBody").innerHTML = softDashes(
    pRow("Short-term gain / loss", cg.stcg.periods_inr) + pRow("Long-term gain / loss", cg.ltcg.periods_inr) +
    pRow("Dividends", inc.dividend.periods_inr) + pRow("Interest", inc.interest.periods_inr));

  let incHtml = f.income_rows.map(r => `<tr>
      <td class="dt">${esc(fmtDate(r.date))}</td><td class="wrap">${esc(r.security || r.ticker)}</td><td>${esc(shortBroker(r.broker))}</td>
      <td>${esc(r.kind)}</td><td>${esc(r.country)}</td>
      <td class="num">${fmtUsd(r.gross_usd)}</td><td class="num">${r.tax_usd ? fmtUsd(r.tax_usd) : "—"}</td>
      <td class="num" title="SBI TTBR for ${esc(fmtDate(r.rate_date_target))}">${esc(r.rate ?? "—")}<div class="muted dt">${esc(fmtDate(r.rate_date))}</div></td>
      <td class="num"><strong>${fmtInr(r.gross_inr)}</strong></td><td class="num">${r.tax_inr ? fmtInr(r.tax_inr) : "—"}</td>
      <td class="muted">${esc(periods[r.period] || "")}</td>
    </tr>`).join("");
  if (!f.income_rows.length) incHtml = `<tr><td colspan="11" class="muted">No dividends or interest in FY ${esc(f.fy)}</td></tr>`;
  else {
    const totU = inc.dividend.gross_usd + inc.interest.gross_usd, taxU = inc.dividend.tax_usd + inc.interest.tax_usd;
    const totI = inc.dividend.gross_inr + inc.interest.gross_inr, taxI = inc.dividend.tax_inr + inc.interest.tax_inr;
    incHtml += `<tr class="total-row"><td colspan="5">FY ${esc(f.fy)} total</td><td class="num">${fmtUsd(totU)}</td><td class="num">${fmtUsd(taxU)}</td><td></td><td class="num">${fmtInr(totI)}</td><td class="num">${fmtInr(taxI)}</td><td></td></tr>`;
  }
  $("itIncBody").innerHTML = softDashes(incHtml);

  $("itFsiTitle").textContent = `Schedule FSI / TR & ${f.ftc_form}`;
  $("itFsiBody").innerHTML = softDashes(f.fsi.length ? f.fsi.map(x => `<tr>
      <td><strong>${esc(x.country)}</strong></td><td>${esc(x.head)}</td><td>${esc(x.kind)}</td>
      <td class="num">${fmtInr(x.income_inr)}</td><td class="num">${fmtInr(x.tax_paid_inr)}</td>
      <td class="num">${x.foreign_tax_rate ? (x.foreign_tax_rate * 100).toFixed(1) + "%" : "—"}</td>
      <td>${esc(x.dtaa_article || "—")}</td><td>${esc(x.credit_section || "—")}</td>
      <td class="num">${fmtInr(x.credit_if_slab_covers_inr)}</td>
    </tr>`).join("") : `<tr><td colspan="9" class="muted">No foreign income in FY ${esc(f.fy)}</td></tr>`);
  $("itNotes").innerHTML = (it.notes || []).map(n => esc(n)).join("<br>");
}

// ---- FAST-DS tab: filed ITR Schedule FA vs statements ----
const FDC_STATUS = {
  declared: ["badge-ok", "Declared"],
  partly_declared: ["badge-warn", "Partly declared"],
  fa_empty: ["badge-warn", "Schedule FA empty"],
  no_fa_form: ["badge-warn", "Form has no Schedule FA"],
  no_return: ["badge-muted", "Return not loaded"],
  ack_only: ["badge-muted", "Only acknowledgement loaded"],
  not_due: ["badge-info", "Return not due yet"],
};
function fdcBadge(cls, text) { return `<span class="badge ${cls}">${esc(text)}</span>`; }
function fdcReturn(r) {
  if (!r) return '<span class="muted">—</span>';
  const bits = [r.form || "ITR", r.ay ? `AY ${r.ay}` : "", r.filed_on ? `filed ${fmtDate(r.filed_on)}` : ""].filter(Boolean);
  return `${esc(bits.join(" · "))}<div class="muted">${esc(r.file || "")}${r.source === "json" ? " (JSON)" : ""}</div>`;
}
function fdcItemResult(declared, note, yearStatus) {
  if (declared === true) return note ? fdcBadge("badge-warn", note) : fdcBadge("badge-ok", "Declared");
  if (declared === false) return fdcBadge("badge-warn", "Not declared");
  const st = FDC_STATUS[yearStatus] || ["badge-muted", "—"];
  return fdcBadge(st[0], st[1]);
}

function renderFastDsCheck() {
  const c = state.fast_ds_check;
  const has = c && !c.error;
  $("fdcSummary").innerHTML = has ? (c.summary || []).map(t => `<li>${esc(t)}</li>`).join("")
    : `<li>${esc((c && c.error) ? "FAST-DS check failed: " + c.error : "Load statements to run the check.")}</li>`;
  if (!has) { $("fdcYearsBody").innerHTML = ""; $("fdcCatBBody").innerHTML = ""; $("fdcCatABody").innerHTML = ""; return; }

  let h = "";
  for (const y of c.years || []) {
    const st = FDC_STATUS[y.status] || ["badge-muted", y.status];
    const r = y.return;
    const retTxt = r ? [r.form || "ITR", r.filed_on ? `filed ${fmtDate(r.filed_on)}` : "", r.file || ""].filter(Boolean).join(" · ") : "";
    h += `<tr class="year-row"><td colspan="7"><strong>CY ${esc(y.calendar_year)}</strong> <span class="muted">· return for AY ${esc(y.ay)} (due ${esc(fmtDate(y.due_date))})${retTxt ? " · " + esc(retTxt) : ""}</span></td><td>${fdcBadge(st[0], st[1])}</td></tr>`;
    if (y.status === "not_due") continue;
    const items = (y.accounts || []).map(a => ({ label: `${a.broker} account ${a.account}`, ...a }))
      .concat((y.holdings || []).map(x => ({ label: `${x.ticker || x.entity}${x.lots > 1 ? ` (${x.lots} lots)` : ""}`, ...x })));
    for (const it of items) {
      h += `<tr><td></td><td colspan="2">${esc(it.label)}</td>
        <td class="num">${fmtInr(it.app_peak_inr)}</td><td class="num">${fmtInr(it.declared_peak_inr)}</td>
        <td class="num">${fmtInr(it.app_closing_inr)}</td><td class="num">${fmtInr(it.declared_closing_inr)}</td>
        <td>${fdcItemResult(it.declared, it.value_note, y.status)}</td></tr>`;
    }
  }
  $("fdcYearsBody").innerHTML = softDashes(h || `<tr><td colspan="8" class="muted">No foreign assets in the loaded statements.</td></tr>`);

  const b = c.category_b || {};
  let hb = (b.rows || []).map(r => `<tr>
      <td>${esc(r.broker)}</td><td>${esc(r.account || "")}</td><td>${esc(r.ticker)}</td>
      <td class="dt">${esc(fmtDate(r.acq_date))}</td><td class="num">${r.quantity != null ? fmtQty(r.quantity) : ""}</td>
      <td>${esc((r.years_missing || []).join(", "))}${(r.years_unread || []).length ? ` <span class="muted">(not loaded: ${esc(r.years_unread.join(", "))})</span>` : ""}</td>
      <td class="num">${fmtUsd(r.fmv_usd)}</td><td class="num">${fmtInr(r.fmv_inr)}</td></tr>`).join("");
  if ((b.rows || []).length) {
    hb += `<tr class="total-row"><td colspan="7"><strong>Total value declared · fee ${esc(fmtInr(b.fee_inr))}${b.within_limit ? "" : " · above the ₹5 crore limit"}</strong></td>
      <td class="num"><strong>${fmtInr(b.total_inr)}</strong></td></tr>`;
  } else {
    hb += `<tr><td colspan="8" class="muted">${(c.returns || []).length ? "No asset held on 31-03-2026 was left out of a loaded return." : "Load the filed ITRs to find assets left out of Schedule FA."}</td></tr>`;
  }
  for (const r of c.needs_returns || []) {
    hb += `<tr><td>${esc(r.broker)}</td><td>${esc(r.account || "")}</td><td>${esc(r.ticker)}</td><td class="dt">${esc(fmtDate(r.acq_date))}</td>
      <td class="num">${r.quantity != null ? fmtQty(r.quantity) : ""}</td><td class="muted">Load the return for CY ${esc((r.years_unread || []).join(", "))}</td>
      <td class="num">${fmtUsd(r.fmv_usd)}</td><td class="num">${fmtInr(r.fmv_inr)}</td></tr>`;
  }
  for (const r of c.not_needed || []) {
    hb += `<tr><td>${esc(r.broker)}</td><td>${esc(r.account || "")}</td><td>${esc(r.ticker)}</td><td class="dt">${esc(fmtDate(r.acq_date))}</td>
      <td></td><td class="muted">${esc(r.reason)}</td><td></td><td class="num muted">${fmtInr(r.fmv_inr)}</td></tr>`;
  }
  $("fdcCatBBody").innerHTML = softDashes(hb);

  const ca = c.category_a || {};
  const caStatus = { likely: ["badge-warn", "Likely not offered"], check: ["badge-info", "Check the return"], no_return: ["badge-muted", "Return not loaded"] };
  let ha = (ca.rows || []).map(r => {
    const st = caStatus[r.status] || ["badge-muted", r.status];
    return `<tr><td><strong>FY ${esc(r.fy)}</strong></td><td>${esc(r.kind)}</td>
      <td class="num">${fmtInr(r.income_inr)}</td><td class="num">${fmtInr(r.foreign_tax_inr)}</td>
      <td class="details-wrap">${esc(r.evidence)}</td><td>${fdcBadge(st[0], st[1])}</td>
      <td class="num">${fmtInr(r.payable_inr)}</td><td class="details-wrap">${esc(r.route)}</td></tr>`;
  }).join("");
  if ((ca.rows || []).length) {
    ha += `<tr class="total-row"><td colspan="2"><strong>Likely not offered</strong></td><td class="num"><strong>${fmtInr(ca.likely_income_inr)}</strong></td>
      <td colspan="3"></td><td class="num"><strong>${fmtInr(ca.likely_payable_inr)}</strong></td><td></td></tr>
      <tr class="total-row"><td colspan="2"><strong>All rows (if none was offered)</strong></td><td class="num"><strong>${fmtInr(ca.all_income_inr)}</strong></td>
      <td colspan="3">${ca.within_limit === false ? "Above the ₹1 crore limit" : ""}</td><td class="num"><strong>${fmtInr(ca.all_payable_inr)}</strong></td><td></td></tr>`;
  } else {
    ha = `<tr><td colspan="8" class="muted">${(c.returns || []).length ? "No foreign income found missing from the loaded returns." : "Load the filed ITRs to check foreign income."}</td></tr>`;
  }
  $("fdcCatABody").innerHTML = softDashes(ha);
  $("fdcCatANotes").innerHTML = (ca.notes || []).map(n => esc(n)).join("<br>");

  $("fdcNotes").innerHTML = (c.notes || []).map(n => esc(n)).join("<br>");
}

function renderFastDs() {
  const fd = state.fast_ds_valuation;
  $("fastDsCard").classList.toggle("hidden", !fd || !fd.share_rows);
  if (!fd || !fd.share_rows) return;
  let h = fd.share_rows.map(r => `<tr>
      <td>${esc(r.broker)}</td><td>${esc(r.account)}</td><td>${esc(r.ticker)}</td>
      <td class="dt">${esc(fmtDate(r.acq_date))}</td><td class="num">${fmtQty(r.quantity)}</td>
      <td class="num">${fmtUsd(r.cost_per_share_usd)}</td><td class="num">${fmtUsd(r.avg_high_low_usd)}</td>
      <td>${esc(r.fmv_basis)}</td><td class="num">${fmtUsd(r.fmv_usd)}</td><td class="num">${fmtInr(r.fmv_inr)}</td>
    </tr>`).join("");
  h += (fd.cash_rows || []).map(c => `<tr>
      <td>${esc(c.broker)}</td><td></td><td>Cash</td><td></td><td></td><td></td><td></td>
      <td>face value</td><td class="num">${fmtUsd(c.cash_usd)}</td><td class="num">${fmtInr(c.cash_inr)}</td>
    </tr>`).join("");
  h += `<tr class="total-row"><td colspan="8"><strong>Total (all rows — select only undeclared assets)</strong></td>
      <td class="num"><strong>${fmtUsd(fd.total_usd)}</strong></td><td class="num"><strong>${fmtInr(fd.total_inr)}</strong></td></tr>`;
  $("fastDsBody").innerHTML = h;
  $("fastDsNotes").innerHTML = (fd.notes || []).map(n => esc(n)).join("<br>");
}

$("btnRefreshRates").onclick = () => postNative({ action: "refreshRates" });
$("btnExportXlsx").onclick = () => postNative({ action: "exportXlsx" });

function showTab(target) {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === target));
  ["trades", "dividends", "schedulefa", "indiatax", "fastds", "statements"].forEach(p => {
    $(`panel-${p}`).classList.toggle("hidden", p !== target);
  });
}
document.querySelectorAll(".tab").forEach(tab => {
  tab.onclick = () => showTab(tab.dataset.tab);
});

// Put every table in a scroll frame (keeps the header pinned and wide tables scrollable).
document.querySelectorAll(".card > table").forEach(t => {
  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  t.parentNode.insertBefore(wrap, t);
  wrap.appendChild(t);
});
// Click a Details cell to show its full text; click again to collapse it.
$("tradesBody").addEventListener("click", (ev) => {
  const td = ev.target.closest("td.details");
  if (td) td.classList.toggle("expanded");
});

window.addEventListener("pywebviewready", () => postNative({ action: "ready" }));
postNative({ action: "ready" });
