
---

## FIRST — READ THESE FILES BEFORE TOUCHING ANYTHING

```bash
cat docs/JRE_DataVerse_Master_Reference.md  # 755-line complete API reference
cat server.js
cat db.js
cat public/index.html
cat plexxis.js
```

The DataVerse reference is the result of a complete endpoint-by-endpoint audit
of every Plexxis API endpoint. Every feature below has a confirmed live data
source in that document. Before writing any new API call, check the reference
first — the endpoint, field names, filter syntax, and gotchas are already
documented. Do not guess at endpoint names or field names.

Before writing any revised file, ask if there is anything else to fold in first.

---

## STACK CONTEXT

Node.js/Express backend. better-sqlite3. Single-file React/Babel frontend
at `public/index.html`. Three core files: `db.js`, `server.js`, `plexxis.js`.
Deployed via GitHub → Render at jre-production-board.onrender.com.

Do NOT suggest Flask, PHP, Python, or any second server. Everything goes
into `server.js` using the existing `plexxisFetch()` and `plexxisPost()`
functions already built in `plexxis.js`.

---

## CRITICAL API RULES — APPLY TO EVERY PLEXXIS CALL

From `docs/JRE_DataVerse_Master_Reference.md`:

1. `is_burden` — use `if (row.is_burden)` not `=== 1` (Oracle returns mixed types)
2. `expense_type` — normalize with `.toLowerCase()` before any comparison
3. `success` in AP/GL responses is a STRING — check `=== "true"` not `=== true`
4. `items` endpoint — always filter `is_active=1` server-side in query param
5. All Express routes must be defined BEFORE the `app.get('*')` catch-all
6. Never use optional chaining `?.` inside JSX onClick inline async functions
7. `PUT /api/jobs/:id` requires full job object — partial patch overwrites nulls
8. HTTP 200 is returned even on Plexxis failure — always validate response body
9. Date filtering syntax: `{"$date":"2026-01-01T00:00:00Z"}` wrapped in `$gte/$lt`
10. Always use `$lt` on end dates (start of next month) — never `$lte` on last day

---

## THIS SESSION — BUILDS IN PRIORITY ORDER

Deploy and test after each build before moving to the next. No stacking.

---

### BUILD 4 — Division-Level Margin Breakdown
**DataVerse source: `job_bgt_transactions` + `divisions` master**

The audit confirmed every transaction in `job_bgt_transactions` has a
`division_id` field. The full 23-division master is in the DataVerse
reference. This enables margin by trade — something nobody at JRE can
see today.

Key divisions for JRE:
- 14 EIFS | 18 MANUFACTURED MASONRY | 25 SIDING
- 27 UNIT MASONRY | 28 WATERPROOFING | 17 JOINT SEALANTS
- 13 COMMERCIAL REPAIRS | 22 RESIDENTIAL REPAIRS

**New route in `server.js`:**
```javascript
// GET /api/financial/division-margin
// Pull job_bgt_transactions for active jobs
// Filter: is_burden falsy, group by division_name
// For each division: sum amount_approved (cost) vs contract charge
// Return: [{ division: "EIFS", cost: 450000, charge: 680000, margin_pct: 33.8 }]
```

**In `index.html` CEO Portal:**
- New section: "Margin by Trade"
- Bar chart or table: each division, cost vs charge, margin %
- Sorted by margin % descending — worst performing trades surface at top

---

### BUILD 5 — Vendor Invoice Processing Flow
**DataVerse sources: `purchase_orders`, `po_details`, AP POST functions**

Current pain: vendor invoices arrive and someone manually matches them to
POs in Plexxis. The full PO → Receipt → AP Bill chain is writable via API
(confirmed in audit — see POST function map in DataVerse reference).

**First — answer this before building:**
How do vendor invoices currently arrive? Email (Mailgun), manual upload,
Procore, or something else? The intake method determines the build approach.

**The match logic (once intake is known):**
```javascript
// 1. Parse invoice: vendor, amount, PO reference if present
// 2. GET /purchase_orders?q={"vendor_code":{"$eq":"SKYBLDG"}} — find open POs
// 3. Match by vendor + amount (fuzzy ±5%)
// 4. Present match to user: "ABC Supply $4,200 → PO 1042, job 325-013, 95% match"
// 5. One-click approve → POST /ap_bill_details_upsert
// IMPORTANT: success field is STRING "true"/"false" — check === "true"
// IMPORTANT: AP bill is FROZEN after GL posting — all matching before GL post
```

**In `index.html`:**
- New "Invoices" tab or panel in Michelle's view
- Pending invoices queue with suggested PO matches
- Approve / Flag for review / Reject actions

---

### BUILD 6 — Submittal Status Context Throughout Board
**DataVerse source: `job_pm_docs`**

Not a gate — just visibility. Everywhere a job appears on the board,
show a small indicator if submittals are pending approval.

**Query per job:**
```javascript
// GET /job_pm_docs?q={"$and":[
//   {"job_number":{"$eq":"XXX"}},
//   {"doc_type":{"$eq":"SUBMITTAL"}}
// ]}
// Filter client-side: items where status !== 'Approved'
// pendingCount > 0 → show indicator
```

Active submittal breakdown (from audit):
- Submitted: 96, Approved: 50, Re-submitted: 2, Open: 2

Show as: small badge on job card "📋 3 submittals pending"
No blocking behavior. Information only.

---

### BUILD 7 — Job Status from Plexxis on Every Job Card
**DataVerse source: `job_statuses` + `jobs.job_status` field**

Plexxis already has WIP Green / Yellow / Red defined as official statuses.
PMs can set them today. Surface them on the board immediately.

The 11 statuses (from audit):
- WIP GREEN, WIP YELLOW, WIP RED
- MONTHLY BILLING, RETAINAGE, COMPLETE
- BONUS PIF/CLOSED, PAID IN FULL, WARRANTY, WRITE OFF BALANCE, CLAIM FILED

**In job card display:**
- Show Plexxis status badge alongside board-computed health
- When they diverge (board=Green, Plexxis=Red) → flag with ⚠️
- Filter billing behavior by status:
  - RETAINAGE → show retention release only
  - MONTHLY BILLING → different cadence
  - COMPLETE/CLOSED → hide from active views

---

### BUILD 8 — team_phones Population from Plexxis
**DataVerse source: `employees` endpoint**

Trivial build — unblocks Twilio SMS testing immediately.

```javascript
// POST /api/admin/sync-team-phones
// 1. plexxisFetch('/employees') — getEmployees() already exists in plexxis.js
// 2. Filter active_flag === 'Y' (48 active employees)
// 3. Upsert into team_phones: name, phone1, email, employee_type, department
// 4. Return { synced: N }
```

Run once → verify team_phones populated → SMS testing unblocked.

---

### BUILD 9 — A/R Person Field in Genesis
**DataVerse source: `job_custom_info` — field exists, nearly empty**

`job_custom_info` has an `A/R Person` field on every job in Plexxis.
Only 2 of 1,458 jobs have it populated. Making it required in Genesis
and writing it back to Plexxis enables automatic billing email routing
via Mailgun to the right GC contact.

**In Genesis intake form (`index.html`):**
- Add "GC Billing Contact" field (name + email)
- Required before Genesis can be marked complete

**In Genesis push route (`server.js`):**
- After `jobs_upsert`, write back via `job_custom_info` upsert
- Field name: `A/R Person`, value: `"Name - email@gc.com"`

---

### BUILD 10 — Sky/JRE Capacity Foundation (data only — no UI yet)
**DataVerse source: `labor_time_logs`**

Not a full build — just start storing weekly labor aggregates so the
trend data exists when the capacity view is ready.

```javascript
// New scheduled job (weekly): GET /api/admin/snapshot-labor-capacity
// Pull labor_time_logs for current week by department
// Aggregate: { week: "2026-W13", field_hours: 1240, sky_hours: 180, pm_hours: 320 }
// Store in new SQLite table: labor_capacity_snapshots
// No UI yet — just capture the data
```

This is cheap to add now, expensive to reconstruct later.

---


