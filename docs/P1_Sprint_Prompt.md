# JRE Production Board — P1 Sprint: Job Portal Overhaul

## Context

You are working on the JRE Production Board, a custom internal operations platform for James River Exteriors (specialty exterior subcontractor, Richmond VA). The board is a Node.js/Express app with better-sqlite3, a single-file React frontend (`public/index.html`) with in-browser Babel transpilation, deployed on Render via GitHub.

**Key files:**
- `public/index.html` — ~11,000 line single-file React frontend
- `server.js` — Express app, mounts route modules
- `db.js` — SQLite schema + prepared statements
- `plexxis.js` — Plexxis ERP DataVerse API client (ORDS REST)
- `routes/` — 30+ route modules (see list below)
- `financial_intelligence.js` — FI scoring engine
- `pricing-engine.js` — Pricing module engine

**Plexxis API:** `https://jre.plexxis.software/dataverse-api/DB1/docs` (ORDS REST). Auth via OAuth client credentials. Key endpoints already used: `/jobs`, `/budget_details`, `/progress_billing_details`, `/contracts`, `/pos`, `/ap_bills`, `/customers`, `/divisions`, `/job_budget_transactions`.

**Coding constraints (CRITICAL):**
- No optional chaining (`?.`) inside deeply nested JSX onClick inline async arrow functions — causes silent Babel parse errors; use ternary operators
- All Express routes must be defined BEFORE `app.get('*')` catch-all in server.js
- No five-digit unicode escapes (`\u{1F5A8}`) in JSX — use literal emoji; in-browser Babel cannot parse them
- `PUT /api/jobs/:id` requires full job object — partial patches overwrite unincluded fields with null
- Always work from the LIVE deployed files, not project knowledge copies
- Brian prefers complete file replacements over patches
- Deploy to Render after each backend change; test live before moving to UI work

**Dark theme:** The UI uses a dark theme (bg: `#0F172A`, cards: `#1a1f2e`, borders: `#2a3040`, text: `#e8eaed`, muted: `#94a3b8`, accent: `#00d4ff`).

---

## P1 Sprint — 6 Items

### 1. Financial Truth (Job Master Layout) on Overview Tab

**What:** Replace the current basic financials panel on the job portal Overview tab with a full Plexxis Job Master view. This is the #1 priority — it's the first thing Brian wants to see when opening a job.

**Target layout (matching Plexxis Job Master report):**

**Job Overview Grid:**
| | Contract | Extras | Revised | Pending | Projected Revised | Actual | Committed | Job-To-Date | Remaining Total | % Spent | Month-To-Date | Week-To-Date |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Total Revenue | | | | | | | | | | | | |
| Material | | | | | | | | | | | | |
| Labor | | | | | | | | | | | | |
| Sub-Contract | | | | | | | | | | | | |
| Equipment | | | | | | | | | | | | |
| Cost Subtotal | | | | | | | | | | | | |
| Gross Margin | | | | | | | | | | | | |
| Net Margin | | | | | | | | | | | | |

**Five Status Blocks (below the grid):**
- Contract Status: Original Contract, Approved Extras, Pending Contracts, Projected Revised, On-Hold, Open, Void
- Budget Status: Original Budget, Approved Adjustments, Pending Adjustments, Budget Overhead, Revised Budget, Open Budget
- Receivable Status: Gross Billed to Date, Retainage AR, Net Billed to Date, Payments Received, Total AR, Last Date Billed, Last Date Paid
- Cash Flow Status: Posted Cost, Total AP, Retainage AP, Payments Made, Payments Received, Net Cash Flow
- Project Status: Last Day of Work, (Over)/Under Billings, % Billed, Job Start Date, Job End Date, Job Status

**Data sources already available in plexxis.js:**
- `getJobBudgetDetails(jobNumber)` → budget lines by cost code with `expense_type`, `budget_original`, `budget_revised`, `actual_total`, `actual_committed`
- `getJobContracts(jobNumber)` → `original_amount`, `committed_amount` (includes approved COs)
- `getJobProgressBilling(jobNumber)` → `total_subcontract`, `outstanding_amount`, billed-to-date = total_subcontract - outstanding_amount (filter to `pb_detail_id === latest_rev_pb_detail_id`)
- Material cost codes end in `.02` (reliable filter)

**Likely new endpoints needed:**
- Retainage data — check if available via `/progress_billing_details` fields or `/ar_invoices`
- Payments received/made — may need `/ap_bills` or `/ar_payments`
- GL balances — `/gl_balance_by_fiscal_period` was identified in the March 31 API audit but not yet implemented
- Week/Month-to-date actuals — filter `job_budget_transactions` by date range

**Implementation approach:**
1. Add new Plexxis API methods if needed (retainage, payments, MTD/WTD)
2. Create a new API endpoint: `GET /api/plexxis/job-master/:jobNumber` that aggregates all data into the Job Master structure
3. Build `JobMasterPanel` React component matching the grid + status blocks layout
4. Replace current Overview tab financials section with JobMasterPanel

---

### 2. Billings vs Cost Trend (Per Job)

**What:** Port the 3-month billings-vs-cost chart from the CEO portal into each job's Overview tab. Shows whether cost is accelerating ahead of revenue — a quick visual gut check.

**Current state:** The CEO portal already computes this data in `ceo-dashboard.js` and `financial_intelligence.js`. The Billings vs Cost view in the CEO portal shows monthly bars (revenue billed vs cost posted) with a running margin line.

**Implementation approach:**
1. Create endpoint: `GET /api/plexxis/job-billings-trend/:jobNumber` that returns last 3 months of billings and costs for a specific job
2. Data source: `job_budget_transactions` filtered by job + date range, grouped by fiscal period. Revenue = `amount_approved` where expense_type revenue-related, Cost = `amount_actual` where cost-related
3. Build compact `BillingsTrendChart` component — small sparkline or mini bar chart (not the full CEO portal table). Show 3 bars for billings, 3 bars for cost, with margin delta indicator
4. Place on Overview tab below the Job Master panel

---

### 3. Buyout Status View (Dollar-Based)

**What:** Per-job view showing how much of each expense type's budget is committed via POs vs. still open. Shows procurement completeness at a glance.

**Layout:**
```
BUYOUT STATUS
──────────────────────────────────────────────────────
Expense Type    Budget      Committed    Open       %
──────────────────────────────────────────────────────
Material        $2,155,659  $1,800,000   $355,659   84%  ████████░░
Labor           $152,170    $0           $152,170    0%  ░░░░░░░░░░
Sub-Contract    $1,316,693  $0           $1,316,693  0%  ░░░░░░░░░░
Equipment       $92,705     $0           $92,705     0%  ░░░░░░░░░░
──────────────────────────────────────────────────────
TOTAL           $3,717,226  $1,800,000   $1,917,226 48%
```

**Data sources:**
- Budget by expense type: already available from `getJobBudgetDetails()` — group by `expense_type`, sum `budget_revised`
- Committed by expense type: same endpoint — `actual_committed` grouped by expense type
- The difference = open/unbought

**Implementation approach:**
1. This may not need a new endpoint — the Job Master endpoint (#1 above) will already have budget and committed by expense type
2. Build `BuyoutStatusPanel` component with progress bars per expense type
3. Place on Overview tab or as a section within the Job Master view

---

### 4. PO Creation from Budget Lines (Initial Buyout)

**What:** PMs generate POs directly from Plexxis budget line items. This is the bulk procurement path — turning budget into purchase orders for the initial material buyout.

**Current state:** `temp-po` route exists for field one-off POs. PMs can create POs with line items, submit for approval, push to Plexxis. The infrastructure is there — we need a "create from budget" flow.

**User flow:**
1. PM opens job → goes to a buyout/PO view
2. Sees budget lines grouped by expense type (especially material)
3. Selects lines to buy out → enters vendor name → system pre-fills quantities and cost codes from budget
4. PO is created in `temp_pos` table with items linked to budget cost codes
5. Normal approval flow: draft → pending_submittal → submitted → approved → push to Plexxis

**Implementation approach:**
1. Add endpoint: `GET /api/plexxis/budget-lines/:jobNumber` — returns budget detail lines with cost codes, expense types, quantities, unit costs (if available from budget import)
2. Build UI in the Materials or Financials tab: "Create PO from Budget" button → shows budget lines → PM selects lines, enters vendor → generates temp-po with items
3. Link PO items back to budget cost codes so buyout % updates automatically
4. When PO is pushed to Plexxis, it should hit the existing `/pos` endpoint

**Key Plexxis budget_details fields:** `cost_code`, `expense_type`, `budget_original`, `budget_revised`, `actual_committed`, `item_code`, `activity_code`

---

### 5. Billing Draft Submission (Commercial Billing PM → Brian Flow)

**What:** PMs submit a detailed rough draft of what they think should be billed this month — % complete per SOV line, stored material amounts, proposed total. Routes to Brian for review before the pay app goes out.

**Current state:** Billing requests exist (`/api/billing/requests`) but they're just flags — "bill this job at 100%" or "commercial billing due by 20th." They don't include the actual line-by-line breakdown. The SOV config (`sov-config.js`) already has the SOV line structure.

**User flow:**
1. PM opens job → clicks "Submit Billing Draft"
2. System loads current SOV lines for the job
3. PM enters % complete for each SOV line (or current period amount)
4. PM enters stored material amount if applicable
5. System calculates proposed billing total
6. PM submits → Brian sees it in the admin billing queue with full detail
7. Brian approves, adjusts, or kicks back

**Implementation approach:**
1. New DB table: `billing_drafts` (id, job_id, cycle_month, cycle_year, status [draft/submitted/approved/rejected], submitted_by, submitted_at, reviewed_by, reviewed_at, notes)
2. New DB table: `billing_draft_lines` (id, draft_id, sov_line_id, description, previous_billed, current_period, stored_materials, total_completed, balance_to_finish)
3. New route module: `routes/billing-drafts.js`
4. Endpoints: `POST /api/billing-drafts/:jobId` (create), `GET /api/billing-drafts/:jobId` (list), `PATCH /api/billing-drafts/:id` (update lines), `POST /api/billing-drafts/:id/submit`, `POST /api/billing-drafts/:id/approve`, `POST /api/billing-drafts/:id/reject`
5. Frontend: new "Billing Draft" section in the Financials tab. PM sees SOV lines, enters percentages, submits.
6. Admin billing view: show pending drafts with detail, approve/reject buttons

---

### 6. Better AI Email Summaries + Urgency Flags

**What:** Upgrade the email intelligence parsing to produce richer, more actionable summaries. Instead of just a headline, the AI should extract exactly what's being asked of JRE, by whom, with what deadline, and flag urgency aggressively.

**Current state:** `routes/email-intel.js` handles inbound email parsing. AI generates: headline, body, action_needed (bool), urgency (high/medium/low), people involved, tags. The comms tab renders these with urgency-colored borders and a RESPOND button.

**What needs to change:**
1. **Prompt engineering upgrade** in email-intel.js — the AI prompt that parses emails needs to extract:
   - **Specific ask:** "GC requesting updated 3-week lookahead for masonry scope" not just "Schedule Update"
   - **Who's asking:** person name + role
   - **Deadline:** explicit date/time if mentioned, or implied urgency ("end of day", "ASAP", "before next OAC")
   - **JRE action required:** what specifically does JRE need to do
   - **Response required:** yes/no, and suggested response type (email reply, document submission, site meeting)
2. **Urgency logic upgrade:**
   - High: explicit deadline within 48 hours, words like "immediately", "ASAP", "critical", RFIs, safety issues
   - Medium: deadline within a week, requests for updated schedules, submittal resubmissions
   - Low: FYIs, meeting minutes, general updates
3. **Display upgrade** in CommsTab — show the structured fields (specific ask, deadline, action required) prominently rather than just the headline + body format

**Implementation:** This is primarily a prompt engineering change in email-intel.js plus minor frontend adjustments to display the richer structure. Find the OpenAI/Anthropic API call that parses emails and upgrade the system prompt + response structure.

---

## Deployment Pattern

1. Make backend changes (new routes, DB migrations)
2. Push to GitHub → Render auto-deploys
3. Check Render logs for startup errors
4. Test endpoints via browser console: `fetch('/api/...', {headers: {'Authorization': 'Bearer ' + localStorage.getItem('jre_token')}}).then(r=>r.json()).then(console.log)`
5. Once backend is solid, update `public/index.html` frontend
6. Push again, verify in browser

## Route Modules Already Mounted (for reference)

```
routes/auth.js, routes/jobs.js, routes/inbox.js, routes/plexxis-integration.js,
routes/inventory.js, routes/billing.js, routes/plexxis-jobs.js, routes/bids.js,
routes/genesis.js, routes/tm-tickets.js, routes/submittals.js, routes/temp-po.js,
routes/grades.js, routes/sov-config.js, routes/product-specs.js, routes/logistics.js,
routes/submittal-docs.js, routes/submittal-coworker.js, routes/change-orders.js,
routes/comms.js, routes/meetings.js, routes/email-intel.js, routes/ceo-dashboard.js,
routes/fi-chat.js, routes/logistics-ai.js, routes/weekly-rollup.js,
routes/stone-pipeline.js, routes/pl-report.js, routes/ap-invoices.js
```

## Portal Tab Structure (current)

```
Overview | Setup | Materials | Submittals | Change Orders | Logistics | Comms | Financials | Project Admin | History
```

## Recommended Build Order

1. **Item 1** (Financial Truth / Job Master) — biggest impact, most data already flows
2. **Item 3** (Buyout Status) — shares the same data, build alongside #1
3. **Item 2** (Billings vs Cost Trend) — data exists in FI engine, extract per-job
4. **Item 6** (AI Email Summaries) — prompt engineering, quick win
5. **Item 4** (PO from Budget) — extends existing temp-po infrastructure
6. **Item 5** (Billing Drafts) — new tables + route + UI, most complex

## Questions to Ask Brian Before Starting

- Do you want items 1-3 all on the Overview tab, or should buyout status live on the Materials tab?
- For the billing draft (#5), should the SOV structure come from the board's sov_config table or directly from Plexxis progress_billing_details?
- On PO from budget (#4): should the vendor selection be a free-text field or do you want a vendor lookup from Plexxis?
