# Continuation Prompt — CEO Portal & Financial Intelligence Session

## What Was Accomplished (March 30, 2026)

### Completed Features
1. **Live P&L Engine** — `/api/pl-report` pulls from Plexxis `/gl_balance_by_fiscal_period` with `q` filter (CRITICAL: unfiltered bulk fetch strips `period_debit_balance` — must always pass `fiscal_year` + `is_profit_loss_account` filters). 2023-2025 returns hardcoded verified data instantly; 2026+ fetches live from Plexxis GL.
2. **CEO Portal Consolidation** — Financials tab merged into CEO Portal as sub-tabs: Overview | P&L Report | Financials | Billings vs Cost | Historical | AI Advisor
3. **CEO Portal Financials from Plexxis** — Contract value, AR, backlog, monthly revenue now pulled from `getAllCostProjections()`, `getAllContracts()`, `getAllProgressBillingDetails()`, `getARInvoices()` in parallel
4. **FI Expense Breakdown** — `costBreakdown` with budget/actual/committed/pctOfTotal per category (equipment, material, labor, sub, overhead)
5. **Tuesday Agenda Generation** — Working with job names, PDF export button, audio cleanup after transcription
6. **Token Bug Fix** — `localStorage.getItem('jre_token')` in 3 locations (Locker Room upload, submittal library, SSE)
7. **Weekly Rollup Fixes** — Removed `tm_tickets.status` crash, removed heavy FI buildReport call, resilient JSON parsing, hardcoded P&L summary

### Key Technical Discoveries
- **Plexxis API quirk**: `/gl_balance_by_fiscal_period` returns empty `period_debit_balance` when fetched without filters. Pass `q={"fiscal_year":{"$eq":2026},"is_profit_loss_account":{"$eq":1}}` and data is complete.
- **`/gl_account_balances`** is transaction-level (per job, per date) — good for job-level P&L but ALL amounts are negative (different sign convention). NOT used for P&L report.
- **`period_debit_balance_c`** = monthly activity (use this). **`debit_balance_c`** = cumulative YTD.
- **Revenue** = negative debit (credits), **COGS/Expenses** = positive debit. Flip revenue with `Math.abs()`.
- **`account_type`** field on balance rows ("Income", "Cost of Goods Sold", "Expense") is the most reliable way to classify accounts — better than static account number mapping.
- **`getGLBalanceByFiscalYear(year)`** added to `plexxis.js` — cached, filtered fetch.

---

## What Needs To Be Done Next

### Priority 1: CEO Portal Overview — Make It Useful
**Current state**: Shows $115M contract value, $0 AR, $43M backlog, $4M monthly revenue. Numbers come from Plexxis but lack context.

**What Brian wants**:
- Trending indicators (up/down arrows, vs last year, vs target)
- "Is this good or bad?" context for each metric
- The $115M contract value seems high — may be including inactive/closed jobs. Needs audit.
- AR showing $0 — `getARInvoices()` returned 4746 rows but the CEO route's AR calculation may have a bug
- Margin Trend section shows "Mar 2026: 100%" which is wrong — needs real margin data from Plexxis billing cycles

**Files**: `routes/ceo-dashboard.js`, `public/index.html` (CEODashboard component around line 8025)

### Priority 2: Billings vs Cost — Stone Revenue & Monthly/PM Breakdown
**Current state**: Shows per-job billing vs cost table but stone jobs show $0 billed (progress billing doesn't capture stone lot billing). No monthly breakdown.

**What Brian wants**:
- Stone revenue visible (same approach as P&L — pull from GL data by job)
- Breakout by month so he can see what needs to be billed
- Breakout by PM so he can ask "is billing coming?"
- Ability to check multiple jobs and ask PM about billing status
- Similar data extraction approach as P&L (use `/gl_balance_by_fiscal_period` with filters)

**Files**: `financial_intelligence.js` (buildReport, jobs_report), `public/index.html` (FinancialIntelView "jobs" sub-tab around line 7513)

### Priority 3: FI Score Audit — What Does 72/B Actually Mean?
**Current state**: Score of 72/100 = B "Solid". Breakdown: Gross Margin 20/20, Cash Flow 17/20, Backlog 20/20, Cost Control 2/20, Billing 13/20.

**Questions to resolve**:
- Cost Control at 2/20 seems harsh — is the equipment % calculation correct?
- The score uses `ANNUAL_HISTORY[2025]` percentages, not live Plexxis data for equipment/sub %
- Cash flow uses `BALANCE_SHEET_HISTORY[2025]` hardcoded values, not live
- Should these scoring inputs come from live Plexxis data now that we have the GL working?

**Files**: `financial_intelligence.js` (scoring functions, ANNUAL_HISTORY, BALANCE_SHEET_HISTORY)

### Priority 4: Data Cleanup Policy
**What Brian wants**:
- After agenda exported to PDF → delete rollup data from DB
- After meeting recording processed + recaps posted → delete audio (DONE) + delete raw transcript
- Option to rename meeting recordings before/after upload
- General: don't keep data that's been consumed and exported

**Files**: `routes/meetings.js` (audio cleanup already done), `routes/weekly-rollup.js` (add delete endpoint), `public/index.html` (add rename UI)

### Priority 5: Plexxis API Optimization
**Current state**: Each feature fetches ALL data and filters client-side. With 100K+ GL balance rows and 17K billing details, this is slow.

**What to do**:
- Use `q` filter parameter on ALL Plexxis fetches (like we did for P&L)
- The DataVerse API supports: `$eq`, `$gt`, `$gte`, `$lt`, `$lte`, `$like`, `$between`
- Available endpoints by domain: Accounting (GL, branches, tax), AP (invoices, bills, vendors, POs), AR (invoices, payments, customers), Equipment, Inventory, Payroll, Project Management (jobs, budgets, contracts, cost projections, progress billing)
- Brian has access to the DataVerse API docs at `https://jre.plexxis.software/ords/DB1/docs`

**Files**: `plexxis.js` (add filtered versions of key functions)

---

## Architecture Reference

### File Map
| File | Purpose |
|------|---------|
| `routes/pl-report.js` | P&L engine — historical (2023-2025) + live (2026+) |
| `routes/ceo-dashboard.js` | CEO Portal Overview API — Plexxis bulk data |
| `routes/weekly-rollup.js` | Tuesday Agenda generation — Claude AI |
| `routes/meetings.js` | Audio upload, transcription, recap generation |
| `financial_intelligence.js` | FI scoring engine, expense breakdown, buildReport() |
| `plexxis.js` | Plexxis DataVerse API client with caching |
| `server.js` | Express app, route mounting, FI cache |
| `public/index.html` | React SPA — all UI components |

### Key Functions
- `plexxis.getGLBalanceByFiscalYear(year)` — Filtered GL balance fetch (the one that works)
- `plexxis.getGLAccountBalances()` — Transaction-level GL (per job, used for test only)
- `plexxis.getAllCostProjections()` — Job contract/budget/completion data
- `plexxis.getAllProgressBillingDetails()` — Billing line items (dedup with `pb_detail_id === latest_rev_pb_detail_id`)
- `financialIntel.buildReport(plexxis, options)` — FI scoring engine (calls 5 Plexxis endpoints)

### P&L Data Flow
```
2023-2025: HISTORICAL_PL constant → instant response
2026+: getGLBalanceByFiscalYear(2026) → filter by period ≤ requestedMonth
       → group by account_number → classify by account_type
       → revenue (abs), COGS (positive), overhead (positive)
       → subcategory via ACCOUNT_MAP → response JSON
```

### CEO Portal Sub-tab Architecture
```
CEO Portal (CEODashboard component)
├── Overview (ceoSubTab="overview") — CEO dashboard KPIs
├── P&L Report (ceoSubTab="pl") — PLDashboard component
├── Financials (ceoSubTab="fi") — FinancialIntelView(defaultSubTab="overview")
├── Billings vs Cost (ceoSubTab="jobs") — FinancialIntelView(defaultSubTab="jobs")
├── Historical (ceoSubTab="history") — FinancialIntelView(defaultSubTab="history")
└── AI Advisor (ceoSubTab="chat") — FinancialIntelView(defaultSubTab="chat")
```

### Verified 2026 P&L Numbers (match Plexxis report Jan-Mar 2026)
- Revenue: $5,726K | COGS: $3,436K | GM: 39.9% | Overhead: $819K | Net: $1,464K
- Sub/Rev: 29.4% | Equipment/Rev: 4.2% | Material/Rev: 20.1% | Overhead/Rev: 14.3%
