# VestLedger [https://vestledger.brews-builds.workers.dev]

**VestLedger** is a free, browser-based tool that turns US brokerage statements into ready-to-file Indian Income Tax **Schedule FA** tables and **FAST-DS 2026** disclosure valuations—entirely on your own device.

Drop in your broker statements, review every calculation and warning in one place, and export a formatted **Excel workbook (`.xlsx`)** or **HTML summary report**.

---

## What It Does

- **Multi-Broker Statement Parsing**: Drag and drop files or entire folders of:
  - **Fidelity** Stock Plan Services monthly/quarterly PDF statements
  - **Morgan Stanley / Shareworks** quarterly & legacy PDF statements
  - **Interactive Brokers (IBKR)** Activity Statement CSVs
  - **Income Tax Return (ITR) JSON** files (for cross-checking prior Schedule FA disclosures)
- **Schedule FA (Table A2 & Table A3)**: Automatically computes calendar-year (Jan–Dec) initial value, peak value, closing balance, gross dividends, and sale proceeds in **INR** using official **SBI TT Buying Rates** and daily US stock prices (Yahoo Finance, with statement prices as fallback), plus issuer HQ address & ZIP code from **SEC EDGAR**.
- **FAST-DS 2026 Valuation**: Computes Fair Market Value as on **31 March 2026** (average of daily high/low on the valuation date or preceding trading day per Rule 3) and summarizes holdings, cost basis, dividends, and sales to help you prepare **Form 1** under the Foreign Assets of Small Taxpayers – Disclosure Scheme, 2026.
- **Reconciliation & Audit Trail**: Flags missing statement periods, duplicate uploads, share-count mismatches, and unparsed events, and tracks RSU vests, ESPP purchases, sells, dividends, and US withholding tax across years.
- **One-Click Exports**: Download a multi-year **Schedule FA Excel workbook (`Schedule_FA_All_Years.xlsx`)** or a printable **HTML summary (`VestLedger_Summary.html`)**.

---

## Privacy First — Your Statements Never Leave Your Device

- **100% In-Browser Processing**: All PDF, CSV, and ITR JSON parsing runs locally inside your browser using WebAssembly. Your statements, account numbers, share quantities, and tax figures are **never uploaded** to any server.
- **No Account or Login Required**: Open the link and start immediately—no sign-up, no tracking, and no cloud storage.
- **Nothing Saved**: Files and session overrides live only in temporary browser memory (`sessionStorage` + RAM) and vanish automatically when you click **Clear** or close the tab.
- **Minimal Public Lookups Only**: The only network requests made are for public market data—**SBI TT Buying Rates** (from GitHub) and public **stock prices / SEC company addresses** (by ticker symbol only, never tied to your holdings or identity).

---

## Schedule FA & FAST-DS 2026 — Official Income Tax Resources

### Schedule FA (Foreign Assets)
Resident Indians (ROR) holding foreign equity (RSUs, ESPP, US brokerage shares) or foreign custodial accounts at any time during the **calendar year (1 Jan – 31 Dec)** must report them in **Schedule FA** using **ITR-2** or **ITR-3** (ITR-1 and ITR-4 do not include Schedule FA). Non-disclosure can attract penalties under the Black Money Act, 2015.

- [Schedule FA – Overview & Applicability (Income Tax India)](https://www.incometaxindia.gov.in/w/schedule_fa)
- [Step-by-Step Guide to Filling Schedules FSI, TR, and FA (Income Tax Portal PDF)](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/Step%20by%20Step%20Guide%20FA%20FSI.pdf)
- [Brochure on Declaring Foreign Assets & Income (Income Tax Portal PDF)](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/brochure%20declaration%20on%20foreign%20assets%20and%20income.pdf)

### FAST-DS 2026 (Foreign Assets of Small Taxpayers – Disclosure Scheme, 2026)
Introduced under Chapter IV of the Finance Act, 2026 (open **16 August 2026 – 31 December 2026**, valuation date **31 March 2026**), FAST-DS 2026 is a one-time voluntary disclosure scheme allowing eligible taxpayers to regularize:
- **Category A**: Undisclosed foreign income or assets not offered to tax (up to ₹1 crore aggregate value).
- **Category B**: Foreign assets acquired from taxed/explained sources (e.g., already-taxed RSUs or assets acquired while NRI/RNOR) that were missed in Schedule FA (up to ₹5 crore aggregate value, for a flat ₹1 lakh fee).

- [FAST-DS 2026 Overview & ITNS 289 Payment FAQs (Income Tax e-Filing Portal)](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/foreign-assets-small-taxpayers-disclosure-scheme-2026)
- [Form 1 of FAST-DS 2026 – Filing Steps & FAQs (Income Tax Portal)](https://www.incometax.gov.in/iec/foportal/newdownloads/form1%20of%20fast%20ds)
- [Official FAST-DS 2026 FAQs (PDF)](https://www.incometaxindia.gov.in/documents/81799/15520974/FAST-DS-FAQs.pdf) & [Supplementary FAQs (PDF)](https://www.incometaxindia.gov.in/documents/d/guest/supplementary-faqs-fast-ds-pdf)

> **Disclaimer**: VestLedger is a self-service calculation and reconciliation aid. Always verify the generated figures against your original broker statements and consult a Chartered Accountant for your specific tax situation.

---
