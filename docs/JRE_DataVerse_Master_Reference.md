# JRE Plexxis DataVerse API — Master Reference Prompt
*Generated from full endpoint audit — March 31, 2026*
*Use this as drop-in context for any coding session touching the Plexxis API*

---

## API Access

- **Base URL:** `https://jre.plexxis.software/ords/db1/dataverse/`
- **Auth:** OAuth2 Client Credentials (configured in Scalar API client and Render env vars)
- **Docs:** `https://jre.plexxis.software/dataverse-api/DB1/docs`
- **SQL Developer Web:** `https://jre.plexxis.software/ords/db1/sql-developer` (user: `brian_burnette`)
- **Pagination:** Default limit 10,000. When `hasMore: true`, paginate with `offset` param
- **Filtering:** Use `q={"field":{"$eq":"value"}}` query param for server-side filtering — always filter `is_active` server-side, never pull full datasets and filter locally

---

## CRITICAL API BEHAVIOR RULES

1. **`is_burden` truthy check** — Oracle ORDS may return boolean, string, or integer. Always use `if (d.is_burden)` not `=== 1`
2. **Material cost codes end in `.02`** — reliable filter: `/\.02$/` on `cost_code` field
3. **`expense_type` is mixed case** — normalize before comparison (`toLowerCase()`)
4. **`jobs_upsert` returns HTTP 200 even on failure** — always validate response body
5. **`project_manager` field** requires exact Plexxis internal username, not display name
6. **`customer` field** requires Plexxis customer code (e.g. `ACKERMAN`), not display name
7. **`budget_details_upsert`:** MAT tab needs `item_code`; LAB needs `activity_code`; SUB needs `item_code`; Other Costs uses `cost` lump sum only (no `quantity`/`unit_cost`); EQP tab invalid via API — use Other Costs with `expense_type: 'Equipment'`
8. **`billed_to_date`** = `total_subcontract - outstanding_amount` from `progress_billing_details`, filtered to `pb_detail_id === latest_rev_pb_detail_id` to dedup revisions
9. **Items endpoint** — always filter `is_active=1` (only 500 active out of 10,000+ total records)
10. **FI endpoint** has 15-minute server-side cache — no modification needed

---

## COMPLETE ENDPOINT MAP

### ✅ LIVE — CORE BOARD ENDPOINTS (use these now)

| Endpoint | Records | Key Use |
|---|---|---|
| `jobs` | Large, paginated | Job cards, status, PM assignment |
| `jobs_report` | Large, paginated | BVA summary per job |
| `job_budget_vs_actual` | 10,000+ paginated | Cost vs budget by cost code (core BVA) |
| `job_cost_balances` | 10,000+ paginated | Date-stamped cost history (time series) |
| `job_bgt_transactions` | 10,000+ paginated | Transaction-level audit trail (76 fields) |
| `contracts` | 4,363 | Contract value, COs, `committed_amount`, `contract_style` |
| `contract_details` | 6,441 | Line items with both cost AND charge (margin at line level) |
| `progress_billing_details` | Large | Billing engine — `billed_to_date`, retention |
| `budgets` | 2,954 | Budget headers with `budget_lab/mat/eqp/sub/msc` split |
| `budget_details` | 10,000+ paginated | Budget line items by cost code |
| `cost_codes` | 163 (101 active) | **Cost code master** — use `default_expense_type` field, not pattern matching |
| `divisions` | 23 | **Trade division master** — division_id, code, name |
| `items` | 10,000+ (500 active) | Item master — always filter `is_active=1` |
| `vendor_item_pricing` | 1,421 | Standard vendor price book |
| `job_special_pricing` | 71 | Job-specific negotiated price overrides |
| `job_contacts` | 3,597 | **PM assignment** — query `contact_role = 'Project Manager'` per job |
| `job_pm_docs` | 3,479 | **Submittals, daily logs, RFIs** — submittal gate data source |
| `job_document_requirements` | 5,960 | Compliance checklist (COI, W-9, Contract, etc.) |
| `job_pm_doc_attachments` | 4,804 | Attachment metadata (filename, date — not actual files) |
| `job_subsections` | 1,786 | Residential lot structure |
| `job_statuses` | 11 | **WIP Green/Yellow/Red + 8 other statuses** |
| `job_codes` | 337 | Cost codes activated per job |
| `job_budgeted_hours` | 817 | Budgeted labor hours by job + activity code |
| `job_activity_codes` | 901 | Labor activity codes enabled per job |
| `employees` | 158 (48 active) | **Full employee roster** — phone, email, department, type |
| `labor_time_logs` | 10,000+ paginated | **Actual labor hours** by employee, job, activity code |
| `time_card_details` | 10,000+ paginated | Timecard lines with dollar amounts (hourly_rate, gross_wage) |
| `activity_codes` | 35 | Labor code master dictionary |
| `payroll_departments` | 27 | Burden rates by department |
| `contacts` | 236 | GC/vendor/internal contact directory |
| `job_reference_documents` | 2,395 | Job document library (contract, submittals, drawings) |
| `gl_balance_by_fiscal_period` | Large | GL balances for FI historical baselines |
| `job_codes_setup` | 1,458 | Per-job cost code tracking config |

---

### ✅ LIVE — REFERENCE / LOOKUP TABLES

| Endpoint | Records | Use |
|---|---|---|
| `contact_types` | 15 | Contact role dictionary |
| `contract_statuses` | 5 | Contract status flags (invoiceable, in budgets, void) |
| `reference_document_types` | 14 | Doc type classifications |
| `payroll_items` | 149 | Earnings/deduction code dictionary |
| `job_custom_info` | 1,458 | `A/R Person` field — nearly empty (2 records populated) |

---

### ⚠️ LIVE BUT PAGINATED — NEEDS OFFSET LOGIC

All endpoints marked 10,000+ require pagination via `&offset=N` increments. For board use, always filter by `job_number` or `job_id` to avoid pulling full dataset:

```
/labor_time_logs?q={"job_number":{"$eq":"325-013"}}&limit=10000
/job_bgt_transactions?q={"job_id":{"$eq":8839}}&limit=10000
/budget_details?q={"job_number":{"$eq":"325-013"}}&limit=10000
```

---

### ❌ DEAD — SKIP ENTIRELY

| Endpoint | Reason |
|---|---|
| All `inventory_*` views (4 endpoints) | 0 records — Plexxis inventory never used |
| All `equipment_*` views (7 endpoints) | 0 records except 2 placeholder entries with zero hours |
| `item_custom_info` | 10,000+ rows but all `field_value = null` |
| `cost_projections` | 2 records — feature never adopted by PMs |
| `cost_projection_details` | 8 records — same 2 jobs |
| `job_pm_doc_responses` | 6 records — feature unused |
| `employee_payroll_settings` | 0 records |
| `employee_custom_info` | "Shirt Size" field only |
| `job_cpr_rates` | 3 records — certified payroll unused |

---

### 🔒 AUTH BLOCKED (401 on `brian_burnette` credential)

- `item_properties`
- `item_type_properties`
- `equipment_log_batches`
- `bid_invitations`

*Ask Neil/Plexxis support if read access is needed — not critical for current build.*

---

## KEY DATA RELATIONSHIPS

```
jobs
 └── job_id → contracts (committed_amount, contract_style)
 └── job_id → budgets (budget_lab, budget_mat, budget_eqp, budget_sub)
 └── job_id → job_budget_vs_actual (BVA by cost_code + expense_type)
 └── job_id → progress_billing_details (billed_to_date, retention)
 └── job_id → job_contacts (PM assignment via contact_role)
 └── job_id → job_pm_docs (submittals, daily logs, RFIs)
 └── job_id → job_document_requirements (COI, W-9, contract compliance)
 └── job_id → labor_time_logs (actual hours by activity_code)
 └── job_id → job_budgeted_hours (budgeted hours by activity_code)
 └── job_id → job_cost_balances (date-stamped cost history)

cost_codes (163 records)
 └── code → budget_details.cost_code (budget line mapping)
 └── code → job_bgt_transactions.cost_code (transaction mapping)
 └── default_expense_type → authoritative expense type (not pattern matching)
 └── division → divisions.name (trade grouping)

divisions (23 records)
 └── division_id → job_bgt_transactions.division_id (filter by trade)
 └── name → time_card_details.division (labor by trade)

employees (48 active)
 └── code → labor_time_logs.employee_code
 └── code → time_card_details.employee_code
 └── payroll_department_code → payroll_departments (burden rate)
```

---

## DIVISION MASTER (23 divisions)

| ID | Code | Name | Cost Code Prefix |
|---|---|---|---|
| 0 | NA | Not Specified | — |
| 11 | CAST STONE MASONRY | Cast Stone Masonry | 04.70.xx |
| 12 | COLUMN COVER | Column Cover | 06.40.xx |
| 13 | COMMERCIAL REPAIRS | Commercial Repairs | — |
| 14 | EIFS | EIFS | 07.20.xx |
| 15 | EXTERIOR TRIM | Exterior Trim | 06.60.xx |
| 16 | FLUID-APPLIED AB | Fluid-Applied Air Barriers | — |
| 17 | JOINT SEALANTS | Joint Sealants | 07.92.xx |
| 18 | MANUFACTURED MASONRY | Manufactured Masonry | 04.72.xx |
| 19 | NATURAL STONE VENEER | Natural Stone Veneer | 04.40.xx |
| 20 | OVERHEAD EXPENSE | Overhead Expense | — |
| 21 | PORTLAND CEMENT S | Portland Cement Stucco | — |
| 22 | RESIDENTIAL REPAIRS | Residential Repairs | — |
| 23 | ROUGH CARPENTRY | Rough Carpentry | 06.10.xx |
| 24 | SHEET METAL FLASHING | Sheet Metal Flashing & Trim | — |
| 25 | SIDING | Siding | 07.46.xx |
| 26 | SPECIALTIES | Specialties | — |
| 27 | UNIT MASONRY | Unit Masonry | 04.20.xx |
| 28 | WATERPROOFING | Waterproofing | 07.10.xx |
| 29 | FRAMING | Framing | 06.10.xx |
| 30 | DEMO | Demolition | — |
| 31 | PAINTING | Painting | — |
| 33 | DAMPPROOFING | Damp-Proofing | — |

---

## MATERIAL COST CODE MAP (`.02` pattern — all confirmed)

| Cost Code | Description | Division |
|---|---|---|
| 04.20.02 | Unit Masonry - Material | Unit Masonry |
| 04.40.02 | Natural Stone Veneer - Material | Natural Stone Veneer |
| 04.70.02 | Cast Stone - Material | Cast Stone Masonry |
| 04.72.02 | Manuf Stone Veneer - Material | Manufactured Masonry |
| 06.10.02 | Rough Carpentry - Material | Rough Carpentry |
| 06.40.02 | Column Cover - Material | Column Cover |
| 06.60.02 | Exterior Trim - Material | Exterior Trim |
| 07.10.02 | Waterproofing - Material | Waterproofing |
| 07.20.02 | EIFS - Material | EIFS |
| 07.46.02 | Siding - Material | Siding |
| 07.60.02 | Sheet Metal - Material | Sheet Metal Flashing |
| 07.92.02 | Joint Sealants - Material | Joint Sealants |

*Rule: `.02` suffix = Material expense type. `.01` = Labor. `.04` = Sub-Contract. `.00` = Equipment.*

---

## JOB STATUSES (11 — from `job_statuses` endpoint)

| Code | Name | Board Behavior |
|---|---|---|
| `WIP GREEN` | Work in Progress - Green | Active — normal |
| `WIP YELLOW` | Work in Progress - Yellow | Active — watch |
| `WIP RED` | Work in Progress - Red | Active — flag, auto-surface in Weekly Rollup |
| `MONTHLY BILLING` | Monthly Billing | Different billing cadence |
| `RETAINAGE` | Retainage | Suppress normal billing, show retention only |
| `COMPLETE` | Complete | Hide from active views |
| `BONUS PIF/CLOSED` | Bonus PIF/NA/Closed | Archive |
| `PAID IN FULL` | Paid in Full | Archive |
| `WARRANTY` | Warranty | Surface in separate warranty view |
| `WRITE OFF BALANCE` | Write Off Balance | Flag for accounting |
| `CLAIM FILED` | Claim Filed | Flag — legal hold |

---

## SUBMITTAL GATE — BUILD SPEC

Query for billing tab gate check:
```javascript
// Active submittals not yet approved — block billing if count > 0
GET /job_pm_docs?q={"job_id":{"$eq":JOB_ID},"doc_type":{"$eq":"SUBMITTAL"}}&limit=1000
// Filter client-side: status NOT IN ['Approved']
const pendingSubmittals = docs.filter(d => d.status !== 'Approved');
```

Active submittal status breakdown (live counts):
- Submitted: 96, Approved: 50, Re-submitted: 2, Open: 2

---

## IMMEDIATE BUILD OPPORTUNITIES (confirmed by audit)

### 1. PM Assignment — Pull Live from `job_contacts`
```javascript
GET /job_contacts?q={"job_id":{"$eq":JOB_ID},"contact_role":{"$eq":"Project Manager"}}
```
No more storing PM in SQLite — always live from Plexxis.

### 2. FI Expense Type Breakdown — Use `budgets` Header
`budgets` endpoint returns `budget_lab`, `budget_mat`, `budget_eqp`, `budget_sub`, `budget_msc` at header level per job — faster than accumulating `budget_details` line by line. Join on `job_id`.

### 3. Cost Code Lookup — Replace Pattern Matching
Load `cost_codes` once on startup. Use `default_expense_type` field for authoritative expense type mapping instead of `/\.02$/` regex. Cache in memory as `{ [code]: { expense_type, division } }`.

### 4. `team_phones` Population — One-Time Pull
`employees` endpoint has `phone1` for all 48 active employees. Pull, filter `active_flag = 'Y'`, populate `team_phones` table. SMS testing unblocked.

### 5. Labor Efficiency Per Job
`job_budgeted_hours` (budget) + `labor_time_logs?q={"job_number":{"$eq":"XXX"}}` (actual) → hours % burned. PM Cards v2 red/yellow signal.

### 6. Daily Log Activity = PM Engagement Signal
`job_pm_docs` where `doc_type = 'DAILY'` — filter by `job_number`, sort by `request_date` desc. Jobs with no daily log in 14+ days → flag in Weekly Rollup.

### 7. `A/R Person` Field — Genesis Required Field
`job_custom_info` has `A/R Person` field on every job, only 2 populated. Make it required in Genesis onboarding → write back to Plexxis via `jobs_upsert`. Feeds Mailgun billing email routing.

---

## CONTRACT STYLE → JOB TRACK MAPPING

| `contract_style` value | Job Track | Count |
|---|---|---|
| `Items` | Track C (Residential/Lot) | 2,236 |
| `Classic (Cost and Charge)` | Track B (T&M) | 365 |
| `Expense Items` | Edge cases | 2 |

Use `contracts.contract_style` for the job track backfill migration.

---

## PRICING HIERARCHY (three-tier lookup)

1. `job_special_pricing` — job + vendor + item specific negotiated price (71 records)
2. `vendor_item_pricing` — standard vendor price book (1,421 records)
3. `items.last_purchase_unit_cost` — most recent actual purchase price (621 items populated)

---

## EMPLOYEE ROSTER STRUCTURE

| Department Code | Description | Count |
|---|---|---|
| Field | Field craft workers | 112 total / 48 active approx |
| SKY | Sky yard staff | 20 |
| Sal PM | Salaried Project Managers | 11 |
| Sal Est | Estimators | 3 |
| Sal Admi | Administration | 3 |
| Sal Off | Office staff | 2 |

8 employees have `employee_type = 'Project Manager'` — authoritative PM roster.

---

## WHAT PLEXXIS DOES NOT TRACK (confirmed empty)

- **Inventory levels** — Fishbowl cutover plan stands; Day Zero batch PO upload creates opening balance
- **Equipment utilization** — 2 placeholder records only; equipment costs go through Other Costs / expense_type: Equipment
- **Cost projections** — feature unused; PMs not entering WIP projections (behavior change needed)
- **RFI responses** — 6 records total; feature unused
- **Job AR contacts** — `job_custom_info` A/R Person field exists but nearly empty

